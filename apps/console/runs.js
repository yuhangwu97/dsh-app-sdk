const kinds = {
  map: '变量映射', agent: 'Agent', team: '多 Agent', subflow: '子流程', review: '人工复核',
  plugin: '插件', retrieve: '知识检索', knowledgeAnswer: '受保护知识问答', branch: '条件分支',
}
const routes = { matched: '命中', otherwise: '否则', success: '成功路径', fallback: '异常路径', submitted: '进入复核', skipped: '无需复核' }
const guidance = {
  INVALID_INPUT: '检查输入结构、映射字段和条件值。数值比较不接受空值或含单位的字符串。',
  DENIED: '核对成员、企业状态、应用版本、知识来源、模型路由范围和插件授权。执行期间的撤权也会中止任务。',
  INSUFFICIENT_EVIDENCE: '检查检索来源、资料版本和当前成员的阅读权限。',
  NOT_CONFIGURED: '核对所选模型、企业知识库与宿主适配器的注册情况。',
  QUOTA_EXCEEDED: '核对应用预算、企业额度与未结算的预占记录。',
  MODEL_UNAVAILABLE: '核对模型服务可用性和供应商回执。',
  MISSING_RECEIPT: '供应商未返回用量。请按请求号核对账单，勿自动重试。',
  MODEL_LIMIT: '检查模型调用次数、上下文长度和供应商限制。',
  TENANT_BUSY: '检查并发限制，检索节点可配置有限次数的繁忙重试。',
  ABORTED: '调用取消、超时或同一批次的其他任务失败，已发出的调用仍可能产生费用。',
  INVALID_OUTPUT: '检查空输出与长度限制。多角色汇总也要为上下文及所有报告预留空间。',
  REVISION_CONFLICT: '核对最新的配置、审批单与原请求状态。请勿盲目重发。',
}

export function runs({ state, node, button, select, requestedRun }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const small = text => node('small', '', text)
  const empty = text => box('panel run-empty', text)
  if (!['admin', 'auditor'].includes(state.role)) return empty('运行记录仅向本企业管理员与审计员开放。')
  const rows = state.runs ?? []
  if (!rows.length) return empty('暂无正式运行记录。请在员工页运行已发布应用后刷新，画布试运行不会记录。')
  const apps = new Map(state.apps.map(a => [a.id, a.name]))
  const title = item => (apps.get(item.app) ?? item.app) + ' · v' + item.revision
  const stamp = item => new Date(item.at).toLocaleString('zh-CN', { hour12: false })
  const badge = item => node('span', 'run-result ' + item.status, item.code ?? (item.status === 'paused' ? '已暂停' : item.reused ? '已复用' : '成功'))
  const query = node('input')
  query.placeholder = '搜索应用、请求号、节点 ID 或错误码'
  query.type = 'search'
  query.value = requestedRun?.requestId ?? ''
  query.setAttribute('aria-label', query.placeholder)
  const status = node('select')
  status.setAttribute('aria-label', '执行状态')
  status.add(new Option('全部状态', ''))
  status.add(new Option('执行成功', 'ok'))
  status.add(new Option('执行失败', 'failed'))
  status.add(new Option('断点暂停', 'paused'))
  status.add(new Option('含断点记录', 'checkpoint'))
  const list = box('run-list')
  const detail = box('panel run-detail')
  const found = small('')
  const root = box('run-center',
    box('panel run-filter', query, status, found),
    box('run-split', list, detail))
  query.oninput = () => { requestedRun = undefined; render() }
  status.onchange = render

  function render() {
    const term = query.value.trim().toLowerCase()
    const matches = rows.filter(row => (!requestedRun || (row.requestId === requestedRun.requestId && row.app === requestedRun.app)) &&
      (status.value === 'checkpoint' ? row.checkpoint : !status.value || row.status === status.value) &&
      [row.app, title(row), row.requestId, row.code, ...row.nodes.flatMap(n => [n.id, n.code])]
        .join(' ').toLowerCase().includes(term))
    found.textContent = '匹配 ' + matches.length + ' / ' + rows.length + ' 次 · 最近 100 次'
    list.replaceChildren()
    if (!matches.length) {
      detail.replaceChildren(box('run-empty', '没有匹配的运行记录。'))
      return
    }
    for (const item of matches) {
      const entry = button('', () => open(item, entry), 'run-entry panel')
      entry.append(box('run-row', node('strong', '', title(item)), badge(item)),
        small(stamp(item) + ' · ' + item.durationMs + ' ms'), node('code', '', item.requestId))
      list.append(entry)
    }
    open(matches[0], list.firstChild)
  }

  function open(item, entry) {
    for (const other of list.children) other.setAttribute('aria-pressed', String(other === entry))
    const edit = node('a', 'link', '查看当前编排')
    edit.href = '#designer'
    edit.onclick = () => select(item.app)
    detail.replaceChildren(
      box('run-head',
        box('run-row', node('h2', '', title(item)), edit),
        node('code', '', item.requestId),
        box('run-row', small(stamp(item) + ' · ' + item.durationMs + ' ms · ' + item.nodes.length + ' 条记录'), badge(item))),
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
    const jump = button('定位失败', () => seek(failed), 'compact')
    const failed = item.nodes.findLastIndex(n => n.code && n.code !== 'ABORTED')
    const playback = box('run-playback',
      box('run-row', node('strong', '', '执行回放'), failed >= 0 ? jump : null),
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
        box('run-row', node('strong', '', (index + 1) + ' / ' + item.nodes.length + ' · ' + kinds[step.kind]), badge(step)),
        node('code', '', step.id), small('开始 +' + step.offsetMs + ' ms · 耗时 ' + step.durationMs + ' ms'))
      if (step.route) current.append(small('路径 · ' + routes[step.route]))
      if (step.code && step.code !== item.code && guidance[step.code]) current.append(small(guidance[step.code]))
    }
    seek(failed >= 0 ? failed : 0)
  }
  render()
  return root
}
