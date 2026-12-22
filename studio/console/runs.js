import { routeReasons } from './smart-routing.js'

const kinds = {
  map: '变量映射', agent: 'Agent', team: '多 Agent', subflow: '子流程', review: '人工复核',
  plugin: '插件', retrieve: '知识检索', knowledgeAnswer: '受保护知识问答', branch: '条件分支',
}
const routes = { matched: '命中', otherwise: '否则', success: '成功路径', fallback: '异常路径', submitted: '进入复核', skipped: '无需复核' }
const failureStage = { request: '请求准备', transport: '网络传输', response: '响应校验', http: '上游接口' }
const guidance = {
  INVALID_INPUT: '检查输入结构、映射字段和条件值。数值比较不接受空值或含单位的字符串。',
  DENIED: '核对成员、企业状态、应用版本、知识来源、模型路由范围和插件授权。执行期间的撤权也会中止任务。',
  INSUFFICIENT_EVIDENCE: '检查检索来源、资料版本和当前成员的阅读权限。',
  NOT_CONFIGURED: '核对所选模型、企业知识库与宿主适配器的注册情况。',
  QUOTA_EXCEEDED: '检查 HTTP 循环范围及重试次数，每次请求都计入 24 次上限。模型调用请核对预算、额度和预占记录。',
  MODEL_UNAVAILABLE: '核对模型服务可用性和供应商回执。',
  MISSING_RECEIPT: '供应商未返回用量。请按请求号核对账单，勿自动重试。',
  MODEL_LIMIT: '检查模型调用次数、上下文长度和供应商限制。',
  TENANT_BUSY: '检查并发限制，检索节点可配置有限次数的繁忙重试。',
  ABORTED: '调用取消、超时或同一批次的其他任务失败，已发出的调用仍可能产生费用。',
  INVALID_OUTPUT: '检查空输出与长度限制。多角色汇总也要为上下文及所有报告预留空间。',
  REVISION_CONFLICT: '核对最新的配置、审批单与原请求状态。请勿盲目重发。',
}
const count = value => value == null ? '未知' : value.toLocaleString('zh-CN')

export function runs({ state, node, button, select, requestedRun }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const small = text => node('small', '', text)
  const empty = text => box('panel run-empty', text)
  if (!['admin', 'auditor'].includes(state.role)) return empty('运行记录仅向本企业管理员与审计员开放。')
  const rows = state.runs ?? []
  if (!rows.length && !requestedRun) return empty('暂无正式运行记录。请在员工页运行已发布应用后刷新，画布试运行不会记录。')
  const apps = new Map(state.apps.map(a => [a.id, a.name]))
  const title = item => (apps.get(item.app) ?? item.app) + ' · v' + item.revision
  const stamp = item => new Date(item.at).toLocaleString('zh-CN', { hour12: false })
  const badge = (item, reused = false) => node('span', 'run-result ' + item.status, item.code ?? (item.status === 'failed' ? '失败'
    : item.status === 'paused' ? '已暂停' : reused ? '已复用' : '成功'))
  const query = node('input')
  query.placeholder = '搜索请求号、trace ID、应用、节点、状态码或错误码'
  query.type = 'search'
  query.value = requestedRun?.traceId ?? requestedRun?.requestId ?? ''
  query.setAttribute('aria-label', query.placeholder)
  const picker = (label, placeholder) => {
    const el = node('select')
    el.setAttribute('aria-label', label)
    el.add(new Option(placeholder, ''))
    return el
  }
  const app = picker('运行应用', '全部应用')
  for (const id of new Set(rows.map(row => row.app))) {
    app.add(new Option(apps.has(id) ? apps.get(id) + ' · ' + id : id, id))
  }
  if (requestedRun && rows.some(row => row.app === requestedRun.app)) app.value = requestedRun.app
  const revision = picker('运行版本', '全部版本')
  const pickRevisions = () => {
    const previous = revision.value
    revision.length = 1
    const values = new Set(rows.filter(row => !app.value || row.app === app.value).map(row => row.revision))
    for (const value of [...values].sort((a, b) => b - a)) revision.add(new Option('v' + value, value))
    revision.value = values.has(Number(previous)) ? previous : ''
  }
  const status = picker('执行状态', '全部状态')
  status.add(new Option('执行成功', 'ok'))
  status.add(new Option('执行失败', 'failed'))
  status.add(new Option('断点暂停', 'paused'))
  status.add(new Option('含断点记录', 'checkpoint'))
  status.add(new Option('含 HTTP 调用记录', 'http'))
  status.add(new Option('HTTP 已重试', 'retries'))
  status.add(new Option('HTTP 响应层级已适配', 'responseRepair'))
  status.add(new Option('HTTP 响应变化待核对', 'responseDrift'))
  status.add(new Option('HTTP 异常跳过', 'skippedErrors'))
  status.add(new Option('HTTP 超出循环上限', 'omitted'))
  const list = box('run-list')
  const detail = box('panel run-detail')
  const found = small('')
  found.setAttribute('role', 'status')
  const requestMatches = button('查看同请求号', () => {
    requestedRun = { app: requestedRun.app, requestId: requestedRun.requestId }
    query.value = requestedRun.requestId
    render()
    query.focus()
  }, 'compact')
  const root = box('run-center',
    box('panel run-filter', query, app, revision, status, requestMatches, found),
    box('run-split', list, detail))
  query.oninput = () => { requestedRun = undefined; render() }
  revision.onchange = status.onchange = render
  app.onchange = () => { pickRevisions(); render() }
  pickRevisions()

  function render() {
    const term = query.value.trim().toLowerCase()
    const exactTrace = term && rows.find(row => row.traceId?.toLowerCase() === term)
    const matches = rows.filter(row => {
      if ((app.value && row.app !== app.value) || (revision.value && String(row.revision) !== revision.value)) return false
      const filter = status.value
      if (filter === 'checkpoint') {
        if (!row.checkpoint) return false
      } else if (['http', 'retries', 'skippedErrors', 'omitted', 'responseRepair', 'responseDrift'].includes(filter)) {
        if (!row.nodes.some(n => n.http?.some(t => filter === 'http' || t[filter]))) return false
      } else if (filter && row.status !== filter) return false
      if (requestedRun) return row.app === requestedRun.app && row.requestId === requestedRun.requestId &&
        (!requestedRun.traceId || row.traceId === requestedRun.traceId)
      if (exactTrace) return row === exactTrace
      return [row.app, title(row), row.requestId, row.traceId, row.code, ...row.nodes.flatMap(n => [n.id, n.code,
        ...(n.http ?? []).flatMap(t => [t.httpStatus && 'HTTP ' + t.httpStatus, failureStage[t.failure], t.responseRepair, t.responseDrift])])]
        .join(' ').toLowerCase().includes(term)
    })
    requestMatches.hidden = !requestedRun?.traceId
    found.textContent = '匹配 ' + matches.length + ' / ' + rows.length + ' 次 · 最近 100 次'
    list.replaceChildren()
    if (!matches.length) {
      detail.replaceChildren(box('run-empty', requestedRun?.traceId ? '当前范围内没有匹配的 trace。' : '没有匹配的运行记录。'))
      return
    }
    for (const item of matches) {
      const entry = button('', () => open(item, entry), 'run-entry panel')
      entry.setAttribute('aria-pressed', 'false')
      entry.append(box('run-row', node('strong', '', title(item)), badge(item)),
        small(stamp(item) + ' · ' + item.durationMs + ' ms'), node('code', '', item.requestId),
        item.traceId ? node('code', '', item.traceId) : small('历史记录 · 无 trace ID'))
      const traces = item.nodes.flatMap(n => n.http ?? [])
      const retries = traces.reduce((sum, t) => sum + (t.retries ?? 0), 0)
      if (retries) entry.append(node('small', 'run-http-retry', 'HTTP 已重试 ' + retries + ' 次'))
      if (traces.some(t => t.responseDrift)) entry.append(node('small', 'run-http-warning', 'HTTP 响应变化待核对'))
      if (traces.some(t => t.responseRepair)) entry.append(node('small', 'run-http-retry', '本次已适配 HTTP 响应层级'))
      if (traces.some(t => t.skippedErrors || t.omitted)) {
        entry.append(node('small', 'run-http-warning', traces.some(t => t.skippedErrors)
          ? 'HTTP 异常跳过，结果不完整' : '按循环上限截取'))
      }
      list.append(entry)
    }
    if (matches.length === 1 || (!term && !requestedRun)) open(matches[0], list.firstChild)
    else detail.replaceChildren(box('run-empty', requestedRun && !requestedRun.traceId
      ? '同一请求号对应多次执行，请按时间、版本或 trace ID 选择。'
      : '匹配到多条执行，请选择一条回放。'))
  }

  function modelDetails(item) {
    const completed = item.status === 'ok' && (!item.checkpoint || item.checkpoint.status === 'complete')
    const models = completed ? item.nodes.filter(step => step.status === 'ok' && step.model && !step.reused) : []
    if (!models.length) return box('run-models', small('当次无可归属的模型回执。用量与费用请按原请求号核查。'))
    const entries = models.map(({ id, model: receipt }) => {
      const { model, provider, demo, usage, estimate, routeReason } = receipt
      const reason = routeReasons.get(routeReason) ?? '选择原因未记录'
      const tokens = usage ? 'Token ' + count(usage.totalTokens) + ' · 输入 ' + count(usage.inputTokens) +
        ' / 输出 ' + count(usage.outputTokens) + ' / 缓存读取 ' + count(usage.cacheReadTokens) : 'Token 未知'
      const fee = (demo ? '模拟预估 ' : '费用预估 ') + (estimate == null ? '未知'
        : estimate > 0 && estimate < 0.000001 ? '< ¥0.000001' : '¥' + estimate.toFixed(6))
      return node('li', 'run-model',
        box('run-row', node('strong', '', model), node('span', 'run-result' + (demo ? ' paused' : ''), demo ? '模拟回执' : '真实回执')),
        node('code', '', id), small('路由 · ' + provider + ' · ' + reason),
        box('run-model-usage', small(tokens), node('small', 'run-money', fee)))
    })
    return box('run-models', node('ul', 'run-model-list', ...entries), small('模拟不扣费，缺失项按原请求号核查。'))
  }

  function httpDetails(trace) {
    const calls = trace.reduce((n, t) => n + t.calls, 0)
    const details = node('details', 'run-http',
      node('summary', '', 'HTTP 请求 · 已进入 ' + trace.length + ' 步 · 共 ' + calls + ' 次调用'))
    details.open = true
    for (const t of trace) {
      const via = t.dependsOn && (t.dependsOn.length ? '依赖 ' + t.dependsOn.join('、') : '起点')
      const metrics = [t.calls + ' 次调用' + (t.retries ? '（含重试 ' + t.retries + ' 次）' : ''), '返回 ' + t.records + ' 条']
      if (t.httpStatus) metrics.push((t.failure === 'http' ? '' : '最近异常 ') + 'HTTP ' + t.httpStatus)
      if (t.failure) metrics.push(failureStage[t.failure] + '失败')
      if (t.filtered) metrics.push('过滤 ' + t.filtered + ' 条')
      if (t.alternate) metrics.push('备用路径 ' + t.alternate + ' 条')
      if (t.omitted) metrics.push('超出上限 ' + t.omitted + ' 条')
      if (t.skippedErrors) metrics.push('异常跳过 ' + t.skippedErrors + ' 条')
      if (t.responseRepair) metrics.push('本次复验通过并采用 ' + t.responseRepair + '，已发布配置未变')
      if (t.responseDrift === 'unverified') metrics.push('响应变化未通过复验，请在连接器市场核对新版文档')
      const severity = t.failed ? ' failed' : t.skippedErrors || t.omitted || t.responseDrift ? ' run-http-warning'
        : t.retries ? ' run-http-retry' : ''
      details.append(box('run-http-step' + severity,
        box('', node('strong', '', '第 ' + t.step + ' 步' + (t.failed ? ' 失败' : '')), via ? small(via) : null),
        node('span', '', metrics.join(' · ')), small(Number.isFinite(t.elapsedMs) ? t.elapsedMs + ' ms' : '')))
    }
    return details
  }

  function open(item, entry) {
    for (const other of list.children) other.setAttribute('aria-pressed', String(other === entry))
    const edit = node('a', 'link', '查看当前编排')
    edit.href = '#designer'
    edit.onclick = () => select(item.app)
    const plugins = [...new Set(item.nodes.map(step => step.plugin).filter(Boolean))]
    const head = box('run-head',
      box('run-row', node('h2', '', title(item)), edit),
      box('run-ids', small('请求号'), node('code', '', item.requestId), small('trace ID'),
        item.traceId ? node('code', '', item.traceId) : small('历史记录 · 未记录')),
      box('run-row', small(stamp(item) + ' · 耗时 ' + item.durationMs + ' ms · ' + item.nodes.length + ' 条记录'), badge(item)),
      plugins.length ? small('工具插件 · ' + plugins.join('、')) : null)
    detail.replaceChildren(
      head, modelDetails(item),
    )
    if (item.checkpoint) {
      const { status, completed, pending } = item.checkpoint
      const hint = {
        complete: '已提交，勿重复运行。',
        paused: '已暂停，原调用者可从员工页恢复。',
        ready: '可由原调用者先查询进度，再决定是否恢复。',
        expired: '已过期，请核对业务结果。',
        unknown: '待核对 ' + pending + ' 的执行结果，禁止直接重试。',
      }
      detail.append(box('run-checkpoint', node('strong', '', '断点 · 已完成 ' + completed.length + ' 步'),
        node('span', '', hint[status]), small('此处为当次状态。按同一请求号查询后续记录。')))
    }
    if (item.code) detail.append(box('run-alert', guidance[item.code] ?? '请按请求号核对宿主服务日志，确认下游调用状态。'))
    if (!item.nodes.length) {
      detail.append(box('run-empty', '未进入流程节点。'))
      return
    }
    const timeline = box('run-timeline')
    const current = box('run-current')
    current.tabIndex = -1
    current.setAttribute('aria-live', 'polite')
    const slider = node('input')
    slider.type = 'range'
    slider.min = '0'
    slider.max = String(item.nodes.length - 1)
    slider.disabled = item.nodes.length === 1
    slider.setAttribute('aria-label', '选择回放步骤')
    slider.oninput = () => seek(Number(slider.value))
    const back = button('上一步', () => seek(Number(slider.value) - 1), 'compact')
    const next = button('下一步', () => seek(Number(slider.value) + 1), 'compact')
    const cause = item.nodes.findLastIndex(n => n.status === 'failed' && n.code !== 'ABORTED')
    const failed = cause >= 0 ? cause : item.nodes.findLastIndex(n => n.status === 'failed')
    const slowest = item.nodes.reduce((index, step, i) => step.durationMs > item.nodes[index].durationMs ? i : index, 0)
    const jump = (label, index) => button(label, () => { seek(index); current.focus() }, 'compact')
    const partial = item.nodes.findIndex(n => n.http?.some(t => t.skippedErrors || t.omitted))
    const retried = item.nodes.findIndex(n => n.http?.some(t => t.retries))
    head.append(box('run-jumps', failed >= 0 ? jump('定位失败节点', failed) : null,
      retried >= 0 ? jump('定位重试节点', retried) : null,
      partial >= 0 ? jump('定位跳过或截取', partial) : null, jump('定位最耗时节点', slowest)))
    const playback = box('run-playback',
      node('strong', '', '执行回放'),
      current, box('run-controls', back, slider, next),
      small('按开始顺序查看历史路径，横条显示起止时间。回放不调用模型或插件。'))
    for (const [i, step] of item.nodes.entries()) {
      const bar = node('span')
      const scale = Math.max(1, item.durationMs)
      bar.style.left = Math.min(99, step.offsetMs * 100 / scale) + '%'
      bar.style.width = Math.max(1, step.durationMs * 100 / scale) + '%'
      const marker = button('', () => seek(i), 'run-marker ' + step.status)
      marker.append(node('span', 'run-seq', String(i + 1).padStart(2, '0')),
        box('run-label', node('strong', '', kinds[step.kind]), node('code', '', step.id)),
        box('run-bar', bar), box('run-time', step.durationMs + ' ms', step.code ? small(step.code) : step.reused ? small('已复用') : step.route ? small(routes[step.route]) : null))
      timeline.append(marker)
    }
    detail.append(playback, timeline)
    function seek(index) {
      slider.value = String(index)
      const step = item.nodes[index]
      back.disabled = index === 0
      next.disabled = index === item.nodes.length - 1
      Array.from(timeline.children).forEach((marker, i) => {
        marker.setAttribute('aria-pressed', String(i === index))
        marker.classList.toggle('run-later', i > index)
      })
      current.replaceChildren(
        box('run-row', node('strong', '', (index + 1) + ' / ' + item.nodes.length + ' · ' + kinds[step.kind]), badge(step, step.reused)),
        node('code', '', step.id), small('开始 +' + step.offsetMs + ' ms · 耗时 ' + step.durationMs + ' ms'))
      if (step.plugin) current.append(small('工具插件 · ' + step.plugin))
      if (step.route) current.append(small('路径 · ' + routes[step.route]))
      if (step.code && step.code !== item.code && guidance[step.code]) current.append(small(guidance[step.code]))
      if (step.http?.length) current.append(httpDetails(step.http))
    }
    seek(failed >= 0 ? failed : 0)
  }
  render()
  return root
}
