// Only the mounted editor owns unsaved inputs and trial results. Never persist them across tenants.
const kinds = {
  map: ['变量映射', '将输入或上游字段填入文本模板。未选中的路径不可读取。', 'M3 4h6v5H3zM15 15h6v5h-6zM6 9v5q0 4 4 4h5M12 15l3 3-3 3M15 4h6M15 8h6'],
  branch: ['条件分支', '使用关键词或条件组判断当前输入。只执行命中和否则中的一条路径。', 'M12 2 22 12 12 22 2 12Z M9 10l3 3 3-3'],
  retrieve: ['知识检索', '默认用上一步输出检索。填写固定检索词后将改用该词，最多取 3 条。', 'M4 4h11v5M4 4v16h8M7 8h4M7 12h2m9 6 3 3m-1-7a4 4 0 1 1-8 0 4 4 0 0 1 8 0'],
  knowledgeAnswer: ['受保护知识问答', '以员工的问题查询绑定的知识来源。正式运行按当前成员的阅读权限返回答案和引用。', 'M12 2 4 6v5q0 7 8 11 8-4 8-11V6Zm-2 7a2 2 0 1 1 3 2q-1 1-1 2m0 3h.01'],
  agent: ['Agent', '把上一步输出和节点指令组合成提示词。', 'M10 4q0 8 8 8-8 0-8 8 0-8-8-8 8 0 8-8Zm9-2v6m-3-3h6m-3 11v5m-2.5-2.5h5'],
  team: ['多 Agent', '将同一份上游输入交给不同角色，各自独立处理，再由汇总 Agent 整理。所有角色沿用当前成员的权限。', 'M8 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-6 8a6 6 0 0 1 12 0m2-16a4 4 0 0 1 0 8m1 2a6 6 0 0 1 5 6'],
  subflow: ['子流程', '复制其他应用已保存的检索、映射、条件或 Agent 步骤。副本只读，使用本应用的权限和预算，不随来源更新。', 'M2 3h14v4H2zM8 10h14v11H8zM4 7v9h4m4-2h6m-6 3h3'],
  plugin: ['调用插件', '使用上一步输出。试运行只执行内置插件，外部插件会显示占位说明。', 'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4'],
  review: ['人工复核', '将结果交给人工复核，只能放在流程末尾。', 'M12 2 4 6v5q0 7 8 11 8-4 8-11V6Zm-4 9 3 3 5-6'],
}

const operators = { eq: '等于', neq: '不等于', contains: '包含', startsWith: '开头是', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', exists: '已填写' }
const routes = { matched: '命中', otherwise: '否则', success: '成功', fallback: '异常路径', skipped: '无需复核', submitted: '将提交复核' }
function describeGroup({ rules, mode }) {
  return rules.map(r => [r.field, operators[r.op], r.value].join(' ').trim()).join(mode === 'all' ? ' 且 ' : ' 或 ')
}
const samples = {
  'connector-lookup': 'A41',
  intake: '{"amount":1800}',
  triage: '收到货后想申请退款',
  brief: '本周完成联调，等待上线审批。',
  policy: '差旅报销需要提交哪些材料？',
  support: '收货后几天内可以申请退货？',
  expense: '差旅报销的发票期限是多久？',
  privacy: '示例联系人林先生，邮箱 lin@example.com。',
  summary: '本周会议决定由产品组周五前提交原型，技术组下周一评估。',
  handoff: '工单 A41 的客户邮箱为 lin@example.com，退款申请待核实。',
}

function symbol(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS(svg.namespaceURI, 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}

// Coordinates are in world units. Zoom and pan belong to the mounted view only.
const width = 218
const height = 78
const limit = 16
const clamp = v => Math.max(0, Math.min(4000, Math.round(v)))
const routed = step => step.kind === 'branch' || step.onError
const hasFallback = step => step.onError || step.steps?.some(hasFallback)
const terminal = step => step.kind === 'review' || step.kind === 'knowledgeAnswer'
const maxEdges = step => terminal(step) ? 0 : routed(step) ? 2 : 4
const executionLimit = list => list.reduce((total, step) => total + (step.repeat ?? 1)
  + (step.members?.length ?? 0) + (step.retries ?? 0) + (step.steps ? executionLimit(step.steps) : 0), 0)
const edgeName = (step, i) => step.kind === 'branch' ? ['命中', '否则'][i] :
  step.onError ? ['成功', '异常'][i] : step.next.length > 1 ? '并行 ' + (i + 1) : '下一步'
const byId = (list, id) => list.find(s => s.id === id)
const incoming = (list, target) => list.filter(s => s.next.includes(target.id))

export function hasKnowledgeAnswer(steps) {
  return steps.some(step => step?.kind === 'knowledgeAnswer' ||
    (Array.isArray(step?.steps) && hasKnowledgeAnswer(step.steps)))
}

export function appKnowledgeSources(studio, appId) {
  return (studio.knowledgeSources ?? []).filter(source => source.ref && source.apps.includes(appId))
}

export function expenseLookups(state, appId) {
  return (state.connectors ?? []).filter(({ kind, binding }) => binding &&
    !binding.http && !binding.mapping?.array && (kind === 'demo' || (['expense', 'order', 'openapi'].includes(kind) && binding.apps.includes(appId))) &&
    state.studio.grants.includes(binding.plugin)).map(row => row.binding)
}

export function employeeUrl(state, app) {
  const steps = app.publishedSteps
  const base = state.publishOrigin + '/apps/' + app.id + '?tenant=' + state.tenant
  if (steps?.length === 1 && steps[0].kind === 'plugin') {
    const match = state.connectors?.find(row => row.binding?.plugin === steps[0].plugin)
    if (match?.binding?.http) return base + '&lookup=http'
    const mapping = match?.binding?.mapping
    if (mapping?.array) {
      const uses = source => mapping.inputs.some(input => input.from === source)
      return base + '&lookup=list' + (uses('page') || uses('offset') ? 'p' : '') +
        (uses('filter') ? 'f' : '') + (uses('id') ? 'i' : '')
    }
    if (['demo', 'order', 'expense', 'openapi'].includes(match?.kind)) return base + '&lookup=single'
  }
  const lookup = steps?.find(step => step.kind === 'knowledgeAnswer')?.lookup
  const kind = state.connectors?.find(row => row.binding?.plugin === lookup)?.kind
  const field = kind === 'order' ? 'order' : kind === 'demo' || kind === 'expense' ? 'expense' : 'record'
  return base + (lookup ? '&lookup=' + field : '')
}

export function knowledgeFlowProblem(steps, sources, lookups = []) {
  if (!hasKnowledgeAnswer(steps)) return ''
  const [step] = steps
  if (steps.length !== 1 || step.kind !== 'knowledgeAnswer' || step.next?.length)
    return '受保护知识问答必须独立成一个节点，不能与其他节点连线或嵌入子流程。'
  if (!step.knowledgeRef) return '请选择此应用可用的知识来源。'
  if (!sources.some(source => source.ref === step.knowledgeRef))
    return '原知识来源已失效或未授权给此应用。请选择可用来源。'
  if (step.lookup && !lookups.some(binding => binding.plugin === step.lookup))
    return '业务连接器未获授权。请重新批准、选择或移除。'
  return ''
}

function arrange(list) {
  // Longest path places a join below all of its inputs, including skipped branches.
  const level = new Map()
  for (let pass = 0; pass < list.length; pass++) {
    for (const source of list) {
      for (const target of source.next)
        level.set(target, Math.max(level.get(target) ?? 0, (level.get(source.id) ?? 0) + 1))
    }
  }
  const rows = new Map()
  for (const step of list) {
    const depth = level.get(step.id) ?? 0
    if (!rows.has(depth)) rows.set(depth, [])
    rows.get(depth).push(step)
  }
  const span = Math.max(...Array.from(rows.values(), row => row.length))
  for (const [depth, row] of rows) {
    row.forEach((step, i) => {
      step.x = clamp(96 + ((span - row.length) / 2 + i) * 250)
      step.y = clamp(80 + depth * 135)
    })
  }
}

function asGraph(source) {
  const list = structuredClone(source)
  if (list[0].id) return list
  list.forEach((s, i) => {
    s.id = 'n' + (i + 1)
    s.next = list[i + 1] ? ['n' + (i + 2)] : []
  })
  arrange(list)
  return list
}

function reachable(list, start, target) {
  const seen = new Set()
  const queue = [start]
  for (const id of queue) {
    if (id === target) return true
    if (seen.has(id)) continue
    seen.add(id)
    queue.push(...byId(list, id).next)
  }
  return false
}

function svgNode(tag, attrs) {
  const item = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value)
  return item
}

export function designer({ state, apply, run, flash, node, button, icon, admin, selected, select }) {
  const { installed, plugins, grants } = state.studio
  const editable = admin()
  const allowed = plugins.filter(p => p.available && grants.includes(p.id))
  const div = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const link = (text, route) => {
    const a = node('a', 'link', text, icon('next'))
    a.href = '#' + route
    return a
  }
  const root = div('designer')
  if (!installed.length) {
    root.append(div('panel empty', node('h2', '', '还没有可编排的应用'),
      node('p', '', editable ? '先从应用市场安装一个模板，再配置执行步骤。' : '请联系管理员安装应用。'),
      link('浏览应用市场', 'market')))
    return root
  }
  const name = app => state.apps.find(a => a.id === app.id)?.name ?? app.name
  let app = installed.find(item => item.id === selected) ?? installed[0]
  let steps, active, dirty, locked
  const knowledgeSources = () => editable ? appKnowledgeSources(state.studio, app.id) : []
  const knowledgeSource = step => knowledgeSources().find(source => source.ref === step.knowledgeRef)
  const knowledgeDraft = () => hasKnowledgeAnswer(steps)
  const bindingProblem = () => editable ? knowledgeFlowProblem(steps, knowledgeSources(), expenseLookups(state, app.id)) : ''
  const sourceStatus = step => editable
    ? knowledgeSource(step)?.name || (step.knowledgeRef ? '来源不可用' : '未选择知识来源')
    : '受保护来源'
  const sources = () => installed.filter(item => item.id !== app.id &&
    item.steps.every(step => ['agent', 'retrieve', 'branch', 'map'].includes(step.kind)))
  function copySteps(target, source) {
    target.steps = structuredClone(source.steps)
    target.label = ('子流程 · ' + name(source)).slice(0, 40).replace(/[\uD800-\uDBFF]$/, '').trim()
  }
  const picker = node('select')
  picker.setAttribute('aria-label', '选择编排应用')
  for (const item of installed) picker.add(new Option(name(item) + ' · ' + item.id, item.id))
  const status = node('span')
  const toolbar = div('fd-toolbar', picker, status)
  const board = div('fd-board')
  const inspector = div('fd-inspector')
  const trace = div('fd-trace')
  trace.setAttribute('aria-live', 'polite')
  const trial = node('textarea')
  trial.maxLength = 2000
  trial.rows = 3
  trial.placeholder = '例如，差旅报销需要提交哪些材料？'
  trial.setAttribute('aria-label', '试运行输入')
  trial.oninput = () => clearTrace()
  const sample = button('填入示例', () => {
    trial.value = samples[app.template] ?? samples.policy
    clearTrace()
    trial.focus()
  }, 'plain')
  const preview = button('', simulate, 'compact')
  const previewLabel = document.createTextNode('试运行')
  preview.append(symbol('M6 4v16l14-8Z'), previewLabel)
  const previewHint = hint('')
  const save = button('保存草稿', () => submit(false))
  const publish = button('发布', () => submit(true), 'primary', 'check')
  const reset = button('撤销修改', () => {
    if (!dirty || window.confirm('放弃本次未保存的修改？')) open(app)
  }, 'plain')
  const download = button('导出 JSON', () => {
    if (knowledgeDraft()) return
    const payload = { id: app.id, template: app.template, steps }
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
    const a = node('a')
    a.href = url
    a.download = app.id + '-flow.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, 'plain')
  download.prepend(symbol('M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'))
  toolbar.append(download)
  if (editable) toolbar.append(reset, save, publish)
  const rail = div('fd-rail', inspector)
  if (editable) {
    rail.append(div('fd-preview', div('fd-row', node('h2', '', '运行预览'), div('fd-actions', sample, preview)), trial,
      previewHint, trace))
  }
  const editor = node('fieldset', 'fd-editor panel', toolbar, div('fd-layout', board, rail))
  if (state.policy?.paused) toolbar.after(div('fd-paused', '当前企业已暂停，可继续保存草稿，恢复后再试运行或发布。'))
  root.append(editor)
  picker.onchange = () => {
    if (dirty && !window.confirm('切换应用将放弃未保存的修改，是否继续？')) {
      picker.value = app.id
      return
    }
    open(installed.find(item => item.id === picker.value))
  }

  function open(next) {
    app = next
    select(next.id)
    picker.value = next.id
    steps = asGraph(app.steps)
    history.length = 0
    missingTrue.clear()
    active = 0
    dirty = false
    trial.value = ''
    trace.replaceChildren()
    refresh()
    requestAnimationFrame(fit)
  }

  function snapshotRows(source) {
    const rows = node('ol', 'fd-snapshot')
    const list = asGraph(source)
    for (const step of list) {
      const outputs = step.next.map((id, i) => edgeName(step, i) + ' → ' + byId(list, id).label)
      const settings = [kinds[step.kind][0], step.plugin, step.instruction,
        step.conditions && describeGroup(step.conditions), step.onlyOnError && '仅异常路径复核',
        step.repeat > 1 && '最多 ' + step.repeat + ' 轮', step.until && '包含「' + step.until + '」时结束',
        step.source === 'library' && '企业知识库',
        step.kind === 'knowledgeAnswer' && sourceStatus(step),
        ...(step.members ?? []).map(m => m.id + ' · ' + m.role + ' · ' + m.task),
        step.retries && '重试 ' + step.retries + ' 次', ...outputs]
      rows.append(node('li', '', step.label, hint(settings.filter(Boolean).join(' · ')),
        step.steps ? snapshotRows(step.steps) : null))
    }
    return rows
  }

  function publishedVersion() {
    if (!app.publishedSteps) return null
    const pending = hasKnowledgeAnswer(app.publishedSteps) ? '知识来源或模型待核对' : '插件授权待核对'
    const release = node('details', 'fd-release',
      node('summary', '', '发布版本 v' + app.revision + (app.published ? '' : ' · ' + pending)))
    release.append(snapshotRows(app.publishedSteps))
    if (editable) release.append(button('将此版本载入画布', () => {
      if (dirty && !window.confirm('载入发布版将放弃未保存的修改，是否继续？')) return
      remember()
      steps = asGraph(app.publishedSteps)
      missingTrue.clear()
      active = 0
      changed()
      refresh()
      fit()
      board.scrollIntoView({ block: 'nearest' })
    }, 'compact'))
    return release
  }

  function updateStatus() {
    root.toggleAttribute('data-unsaved', dirty)
    const enabled = state.apps.find(row => row.id === app.id)?.enabled
    const released = app.published && !app.dirty
    status.textContent = dirty ? '未保存' : !app.published ? (app.revision ? '授权待核对' : '草稿') : app.dirty ? '有新草稿' : '已发布'
    status.className = 'badge ' + (dirty || !released ? 'waiting' : 'enabled')
    reset.disabled = !dirty
    const protectedFlow = knowledgeDraft()
    const invalidBinding = bindingProblem()
    save.disabled = !dirty || !!invalidBinding
    undo.disabled = !history.length
    preview.disabled = !!state.policy?.paused
    sample.hidden = trial.hidden = protectedFlow
    previewLabel.data = protectedFlow ? '查看示意' : '试运行'
    previewHint.textContent = protectedFlow ? '仅示意运行方式。不会查询知识来源、调用模型或生成真实引用。' :
      '使用当前画布。Agent 仅生成提示词，人工复核不发起审批。'
    const missingModel = protectedFlow && app.knowledgeModelReady === false
      ? '请在「模型与成本」选择已授权给此应用的模型，再发布知识问答。' : ''
    publish.disabled = preview.disabled || !enabled || !!app.canary || !!invalidBinding || !!missingModel || (!dirty && released)
    problems.textContent = problem(invalidBinding)[0] ?? missingModel
    publish.title = invalidBinding || missingModel || (app.canary ? '请先到发布中心全量发布或撤回灰度' :
      !enabled ? '先在应用与预算中启用应用' : '使用当前画布更新发布版本')
    download.disabled = protectedFlow
    download.title = protectedFlow ? '请保存后到私有市场导出模板，知识来源与业务连接器不会随模板导出。' : ''
  }

  function clearTrace() {
    trace.replaceChildren()
    for (const box of cards.children) box.classList.remove('fd-ran', 'fd-skipped')
  }
  function changed() {
    dirty = true
    clearTrace()
    updateStatus()
  }

  function refresh() {
    updateStatus()
    paint()
    configure()
  }

  const stage = div('fd-stage')
  stage.setAttribute('aria-label', '流程画布，拖动空白处平移')
  const wires = svgNode('svg', { class: 'fd-wires', 'aria-hidden': true })
  const cards = div('fd-cards')
  const space = div('fd-space', wires, cards)
  const tools = div('fd-tools')
  const palette = div('fd-palette')
  const problems = hint('')
  const count = hint('')
  const scale = button('', fit, 'plain')
  scale.title = '适应画布'
  const mode = div('fd-mode')
  const version = div('fd-version')
  const undo = button('撤回', () => {
    if (!history.length || locked) return
    const last = history.pop()
    steps = last.steps
    active = last.active
    missingTrue = last.missingTrue
    dirty = last.dirty
    clearTrace()
    refresh()
    fit()
  }, 'plain')
  undo.title = '撤回上一次移动或结构调整'
  const zoomOut = button('−', () => zoom(factor / 1.25), 'plain')
  const zoomIn = button('＋', () => zoom(factor * 1.25), 'plain')
  zoomOut.setAttribute('aria-label', '缩小')
  zoomIn.setAttribute('aria-label', '放大')
  const tidy = button('自动整理', () => {
    remember()
    arrange(steps)
    changed()
    refresh()
    fit()
  }, 'plain')
  tools.append(zoomOut, scale, zoomIn, button('适应', fit, 'plain'))
  if (editable) tools.append(undo, tidy)
  stage.append(space)
  const footer = div('fd-bar', count, tools)
  board.append(palette, mode, stage, footer, problems, version)
  // Cutting the first branch must not silently promote its fallback to the matching path.
  let missingTrue = new Set()
  const slotIndex = (step, i) => missingTrue.has(step.id) ? 1 - i : i
  const history = []
  let factor = 1, left = 0, top = 0, origin, gesture
  const activeStep = () => steps[active]
  const idx = step => steps.indexOf(step) + 1
  const canLink = (from, to) => to.kind !== 'knowledgeAnswer' && from.next.length < maxEdges(from) &&
    !from.next.includes(to.id) && !reachable(steps, to.id, from.id)

  function remember() {
    if (history.length >= 30) history.shift()
    history.push({ steps: structuredClone(steps), active, dirty, missingTrue: new Set(missingTrue) })
    undo.disabled = false
  }

  function transform() {
    space.style.transform = 'translate(' + left + 'px,' + top + 'px) scale(' + factor + ')'
    stage.style.backgroundPosition = left + 'px ' + top + 'px'
    stage.style.backgroundSize = 18 * Math.max(0.55, factor) + 'px ' + 18 * Math.max(0.55, factor) + 'px'
    scale.textContent = Math.round(factor * 100) + '%'
  }
  function fit() {
    if (!stage.clientWidth) return
    const xs = steps.map(s => s.x), ys = steps.map(s => s.y)
    const w = Math.max(...xs) + width - Math.min(...xs)
    const h = Math.max(...ys) + height - Math.min(...ys)
    factor = Math.max(.08, Math.min(1, (stage.clientWidth - 48) / w, (stage.clientHeight - 64) / h))
    left = (stage.clientWidth - w * factor) / 2 - Math.min(...xs) * factor
    top = (stage.clientHeight - h * factor) / 2 - Math.min(...ys) * factor
    transform()
  }
  function zoom(value, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
    const next = Math.max(.08, Math.min(2, value))
    left = x - (x - left) * next / factor
    top = y - (y - top) * next / factor
    factor = next
    transform()
  }
  stage.onwheel = e => {
    if (!(e.ctrlKey || e.metaKey)) return
    e.preventDefault()
    const box = stage.getBoundingClientRect()
    zoom(factor * (e.deltaY > 0 ? .9 : 1.1), e.clientX - box.left, e.clientY - box.top)
  }

  function position(box, step) {
    box.style.left = step.x + 'px'
    box.style.top = step.y + 'px'
  }
  function drawEdges() {
    wires.replaceChildren()
    for (const source of steps) {
      source.next.forEach((id, i) => {
        const target = byId(steps, id)
        const x = source.x + width / 2, y = source.y + height
        const u = target.x + width / 2, v = target.y
        const dx = u - x, dy = v - y
        let midX = (x + u) / 2
        const midY = (y + v) / 2
        let path
        if (dy >= 36) {
          path = 'M' + x + ' ' + y + ' C' + x + ' ' + midY + ' ' + u + ' ' + midY + ' ' + u + ' ' + (v - 6)
        } else {
          if (Math.abs(dx) < width + 30) midX = Math.max(x, u) + width / 2 + 32
          path = 'M' + x + ' ' + y + ' q0 18 14 18 H' + midX + ' V' + (v - 18) + ' H' + u + ' V' + (v - 6)
        }
        const group = svgNode('g', { class: 'fd-edge' + (source === activeStep() ? ' fd-focus' : '') +
          (routed(source) && slotIndex(source, i) === 1 ? ' fd-false' : '') })
        group.append(svgNode('path', { d: path }), svgNode('path', { d: 'M' + (u - 4) + ' ' + (v - 11) + ' l4 5 4-5' }))
        if (source.next.length > 1 || routed(source)) {
          const label = svgNode('text', { x: midX, y: midY + 4, 'text-anchor': 'middle' })
          label.textContent = edgeName(source, slotIndex(source, i))
          group.append(svgNode('rect', { x: midX - 25, y: midY - 11, width: 50, height: 22, rx: 6 }), label)
        }
        wires.append(group)
      })
    }
  }

  function linkMode(from) {
    origin = from
    for (const [i, box] of Array.from(cards.children).entries()) {
      box.classList.toggle('fd-target', !!origin && canLink(origin, steps[i]))
      box.classList.toggle('fd-source', origin === steps[i])
    }
    if (origin) {
      const what = routed(origin) ? edgeName(origin, slotIndex(origin, origin.next.length)) : '下一步'
      mode.replaceChildren('选择「' + origin.label + '」的' + what + '目标', button('取消连线', () => linkMode(null), 'plain'))
    } else {
      const protectedFlow = knowledgeDraft()
      mode.replaceChildren(hint(protectedFlow ? '受保护知识问答以单节点运行。' :
        editable ? '拖动节点布局，点击底部端点后选择目标。拖动画布平移。' : '只读模式 · 选择节点查看配置，拖动画布平移。'))
      if (editable && protectedFlow) mode.append(button('切换为普通编排', switchToAgent, 'plain'))
      if (editable && !protectedFlow && !allowed.length) mode.append(link('插件授权', 'plugins'))
    }
  }

  function connect(source, target) {
    if (locked || !editable) return
    if (!canLink(source, target)) return flash('请避免重复连线、环路或超出分支上限。', true)
    remember()
    if (missingTrue.delete(source.id)) source.next.unshift(target.id)
    else source.next.push(target.id)
    active = steps.indexOf(source)
    changed()
    refresh()
  }

  function choose(index) {
    if (origin) {
      if (origin === steps[index]) return linkMode(null)
      return connect(origin, steps[index])
    }
    active = index
    for (const [i, card] of cards.querySelectorAll('.fd-step').entries())
      card.setAttribute('aria-pressed', String(i === index))
    drawEdges()
    configure()
    if (matchMedia('(max-width: 720px)').matches) inspector.scrollIntoView({ block: 'nearest' })
  }

  // Use pointer capture for both mouse and touch. The link port stays clickable for keyboard users.
  stage.onpointerdown = e => {
    if (e.button || !e.isPrimary || locked || e.target.closest('.fd-port')) return
    const card = e.target.closest('.fd-step')
    if (card && (origin || !editable)) return
    const step = card && steps[Array.from(cards.children).indexOf(card.parentElement)]
    gesture = { id: e.pointerId, card, step, x: e.clientX, y: e.clientY, left: step?.x ?? left, top: step?.y ?? top }
    const capture = card || stage
    capture.setPointerCapture(e.pointerId)
  }
  stage.onpointermove = e => {
    if (e.pointerId !== gesture?.id || locked) return
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y
    const { step, card } = gesture
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) < 4) return
      gesture.moved = true
      if (step) {
        remember()
        changed()
        card.parentElement.classList.add('fd-moving')
      }
    }
    if (step) {
      step.x = clamp(gesture.left + dx / factor)
      step.y = clamp(gesture.top + dy / factor)
      position(card.parentElement, step)
      drawEdges()
    } else {
      left = gesture.left + dx
      top = gesture.top + dy
      transform()
    }
  }
  stage.onlostpointercapture = e => {
    if (e.pointerId !== gesture?.id) return
    gesture.card?.parentElement.classList.remove('fd-moving')
    gesture = null
  }
  stage.onkeydown = e => { if (e.key === 'Escape') linkMode(null) }

  function switchToAgent() {
    if (!editable || locked || !knowledgeDraft()) return
    if (!window.confirm('切换将清除草稿中的知识绑定和回答指令，保留一个空白 Agent 节点。已发布版本不受影响。继续切换？')) return
    const { id, x, y } = activeStep()
    changeSettings(() => {
      steps = [{ id, x, y, next: [], kind: 'agent', label: '生成答复', instruction: '' }]
      active = 0
      missingTrue.clear()
    })
    fit()
  }

  function switchToKnowledge() {
    if (!editable || locked || knowledgeDraft() || !knowledgeSources().length) return
    const current = dirty ? '当前画布含未保存的修改。' : ''
    if (!window.confirm(current + '切换将替换画布上的所有节点和连线。保存或发布前，可点「撤回」恢复原画布。继续切换？')) return
    const { id, x, y } = activeStep()
    remember()
    steps = [{ id, x, y, next: [], kind: 'knowledgeAnswer', knowledgeRef: '',
      label: kinds.knowledgeAnswer[0], instruction: '' }]
    active = 0
    missingTrue.clear()
    changed()
    refresh()
    fit()
    inspector.querySelector('.fd-source-select').focus()
  }

  // Adding to a linear path preserves its successor. New split paths always join again.
  function append(kind) {
    if (!editable || locked || knowledgeDraft()) return
    if (kind === 'subflow' && !sources().length)
      return flash('请先安装另一款仅含 Agent、映射、检索或条件的应用，例如会议纪要。', true)
    const target = kind === 'review' ? steps.find(s => !s.next.length) : activeStep()
    if (!target) return
    const before = target.kind === 'review' || routed(target) || target.next.length > 1
    const after = before ? [target.id] : target.next
    const fallback = kind === 'fallback'
    const split = kind === 'parallel' || kind === 'branch' || fallback
    if (kind === 'parallel' && before) return flash('请在普通节点下方添加并行路径。', true)
    const extra = split ? 2 + Number(kind === 'branch') + Number(!after.length) : 1
    if (steps.length + extra > limit) return flash('当前操作需要 ' + extra + ' 个空位。最多 16 个节点。', true)
    remember()
    let n = 0
    const added = []
    function make(type, label = kinds[type][0], instruction = '') {
      let id
      do { id = 'n' + ++n } while (byId(steps, id))
      const step = { id, kind: type, label, instruction, next: [] }
      if (type === 'map') step.instruction = '{{input}}'
      if (type === 'plugin') step.plugin = allowed[0].id
      if (type === 'team') {
        step.label = '多角色协作'
        step.instruction = '核对各角色的结论，按事实、风险和行动项汇总，保留待确认事项。'
        step.members = [
          { id: 'facts', role: '事实核对员', task: '摘录已确认的事实，列出缺失的依据。' },
          { id: 'risk', role: '风险分析师', task: '列出风险、影响范围与下一步建议。' },
        ]
      }
      if (type === 'subflow') copySteps(step, sources()[0])
      added.push(step)
      return step
    }
    const first = kind === 'parallel' || fallback ? null : make(kind)
    if (split) {
      const condition = kind === 'branch'
      const mapping = fallback && target.kind === 'map'
      const a = make(mapping ? 'map' : 'agent', condition ? '命中处理' : '提取要点', '提取输入中的要点，不添加新信息。')
      const b = make(mapping ? 'map' : 'agent', condition ? '其他情况' : '提取待办', '列出需要核实的事项。')
      if (fallback) {
        target.onError = true
        a.label = '整理检索结果'
        a.instruction = '保留检索依据、原始问题和段落编号，不补充未查到的信息。'
        b.label = '检索异常处理'
        b.instruction = '说明暂时无法提供依据，建议转人工处理。'
      }
      if (mapping) {
        a.label = '传递映射结果'
        a.instruction = '{{input}}'
        b.label = '提示补充资料'
        b.instruction = '缺少必要字段，请核对资料。'
      }
      const join = after.length ? after : [mapping ? make('map', '汇合结果', '{{input}}').id
        : make('agent', '汇总结果', '整理收到的结果。').id]
      a.next = [...join]
      b.next = [...join]
      if (condition) {
        first.instruction = '报销'
        first.next = [a.id, b.id]
      } else target.next = [a.id, b.id]
    } else first.next = [...after]
    if (first) {
      if (before) {
        for (const parent of incoming(steps, target))
          parent.next = parent.next.map(id => id === target.id ? first.id : id)
      } else target.next = [first.id]
    }
    steps.splice(steps.indexOf(target) + Number(!before), 0, ...added)
    active = steps.indexOf(fallback ? target : added[0])
    // Keep horizontal adjustments when inserting a single node into a custom layout.
    if (split) arrange(steps)
    else {
      const row = target.y + (before ? 0 : 135)
      if (row > 4000 || steps.some(s => s.y > 3865 && s.y > row - 120)) arrange(steps)
      else {
        for (const s of steps) if (s.y > row - 120) s.y += 135
        first.x = target.x
        first.y = row
      }
    }
    changed()
    refresh()
    fit()
    const editor = inspector.querySelector(['agent', 'branch', 'map'].includes(kind) ? 'textarea' : 'input')
    editor.focus({ preventScroll: true })
    editor.select()
    if (matchMedia('(max-width: 720px)').matches) inspector.scrollIntoView({ block: 'nearest' })
    if (split) flash('已插入示例路径，请核对两条路径的条件和节点配置。')
  }

  function removeStep(step) {
    remember()
    for (const parent of incoming(steps, step)) {
      const targets = [...new Set(parent.next.flatMap(id => id !== step.id ? [id] : step.next))]
      if (targets.length > maxEdges(parent)) {
        // Refuse to drop outgoing edges implicitly.
        const prior = history.pop()
        steps = prior.steps
        missingTrue = prior.missingTrue
        refresh()
        return flash('删除后将超过上游节点的连线限制，请先断开多余连线。', true)
      }
      if (routed(parent)) {
        if (!targets.length || targets.length === 2) missingTrue.delete(parent.id)
        else if (parent.next[0] === step.id && !step.next.length) missingTrue.add(parent.id)
      }
      parent.next = targets
    }
    missingTrue.delete(step.id)
    steps.splice(active, 1)
    active = Math.min(active, steps.length - 1)
    changed()
    refresh()
  }

  function paint() {
    const choices = { ...kinds, parallel: ['并行', '', 'M12 3v5M5 14v-4h14v4M5 14H2v6h6v-6H5m14 0h-3v6h6v-6h-3'] }
    palette.replaceChildren()
    if (editable && !knowledgeDraft()) {
      for (const [kind, [title,, path]] of Object.entries(choices)) {
        if (kind === 'knowledgeAnswer') continue
        const add = button(title, () => append(kind), 'fd-add fd-' + kind)
        add.prepend(symbol(path))
        add.setAttribute('aria-label', '添加' + title)
        const reason = steps.length >= limit ? '最多 16 个节点' :
          kind === 'plugin' && !allowed.length ? '请先授权可用插件' :
          kind === 'review' && steps.some(s => s.kind === 'review') ? '已添加人工复核' : ''
        add.disabled = !!reason
        add.title = reason || (['branch', 'parallel'].includes(kind) ? '插入两条示例路径，随后汇合' : '添加' + title)
        palette.append(add)
      }
      if (knowledgeSources().length) {
        const action = button('切换为受保护知识问答', switchToKnowledge, 'fd-add fd-knowledgeAnswer')
        action.prepend(symbol(kinds.knowledgeAnswer[2]))
        palette.append(action)
      }
    }
    count.textContent = steps.length + ' / ' + limit + ' 节点 · 展开 ' + executionLimit(steps) + ' / 32 步'
    cards.replaceChildren()
    for (const [i, step] of steps.entries()) {
      const [title,, path] = kinds[step.kind]
      const text = node('span', 'fd-text', node('strong', '', step.label || title), hint(description(step)))
      const card = button('', () => choose(i), 'fd-step fd-' + step.kind)
      card.setAttribute('aria-pressed', String(active === i))
      const box = div('fd-box', card)
      position(box, step)
      const index = node('span', 'fd-index', String(i + 1).padStart(2, '0'))
      card.append(node('span', 'fd-glyph', symbol(path)), text, index)
      if (!incoming(steps, step).length) box.append(node('span', 'fd-entry', '起点'))
      else box.append(node('span', 'fd-in'))
      if (!step.next.length) box.append(node('span', 'fd-exit', '终点'))
      if (editable && step.next.length < maxEdges(step)) {
        const port = button('+', () => {
          if (origin === step) return linkMode(null)
          linkMode(null)
          active = i
          configure()
          drawEdges()
          for (const [j, c] of cards.querySelectorAll('.fd-step').entries()) c.setAttribute('aria-pressed', String(j === i))
          linkMode(step)
        }, 'fd-port')
        port.setAttribute('aria-label', '从节点 ' + (i + 1) + ' 连线')
        port.title = '选择后点击目标节点'
        box.append(port)
      }
      cards.append(box)
    }
    drawEdges()
    linkMode(null)
    version.replaceChildren()
    const release = publishedVersion()
    if (release) version.append(release, link('发布中心', 'releases'))
    if (app.canary) version.append(hint('灰度发布中，可继续保存草稿。请先到发布中心全量发布或撤回灰度。'))
  }

  function edges(step) {
    const group = div('fd-edges')
    if (incoming(steps, step).length > 1) group.append(hint('汇合时按节点编号合并实际执行的输入。'))
    if (terminal(step)) return group
    group.append(node('strong', '', routed(step) ? '分支路径' : '输出连线'))
    for (const [i, id] of step.next.entries()) {
      const next = byId(steps, id)
      const jump = button(idx(next) + ' · ' + next.label, () => {
        linkMode(null)
        choose(steps.indexOf(next))
      }, 'plain')
      const cut = button('断开', () => {
        remember()
        if (routed(step)) {
          if (step.next.length === 2 && i === 0) missingTrue.add(step.id)
          else missingTrue.delete(step.id)
        }
        step.next.splice(i, 1)
        changed()
        refresh()
      }, 'plain fd-cut')
      group.append(div('fd-edge-row', hint(edgeName(step, slotIndex(step, i))), jump, editable ? cut : null))
    }
    if (editable && routed(step) && step.next.length === 2) {
      group.append(button(step.onError ? '交换成功与异常' : '交换命中与否则', () => {
        remember()
        step.next.reverse()
        changed()
        refresh()
      }, 'compact'))
    }
    if (editable && step.next.length < maxEdges(step)) {
      const target = node('select')
      const slot = routed(step) ? edgeName(step, slotIndex(step, step.next.length)) : step.next.length ? '并行' : '下一步'
      target.setAttribute('aria-label', '添加' + slot + '连线')
      target.add(new Option('＋ 连接' + slot + '节点', ''))
      for (const option of steps) {
        if (canLink(step, option)) target.add(new Option(idx(option) + ' · ' + option.label, option.id))
      }
      target.disabled = target.length < 2
      target.onchange = () => { if (target.value) connect(step, byId(steps, target.value)) }
      if (!target.disabled) group.append(target)
    }
    return group
  }

  function problem(invalidBinding = bindingProblem()) {
    if (invalidBinding) return [invalidBinding]
    const missing = steps.find(step => !step.label.trim() ||
      (['agent', 'map', 'team', 'branch'].includes(step.kind) && !step.conditions && !step.instruction.trim()) ||
      (step.kind === 'plugin' && !allowed.some(p => p.id === step.plugin)))
    if (missing) return ['请补全节点 ' + idx(missing) + ' 的名称、指令或授权插件。', missing]
    for (const step of steps) {
      if (step.onlyOnError && !steps.some(hasFallback)) return ['请先配置映射或检索的异常分支，或改为始终复核。', step]
      if (step.kind === 'map' || step.conditions) {
        const parents = incoming(steps, step).map(s => s.id)
        const fields = step.conditions ? step.conditions.rules.map(r => r.field.trim()) :
          [...step.instruction.matchAll(/\{\{([^{}]*)\}\}/gu)].map(m => m[1].trim())
        if (step.kind === 'map' && (fields.length > 24 || /\{\{|\}\}/.test(step.instruction.replace(/\{\{[^{}]*\}\}/gu, ''))))
          return ['请核对节点 ' + idx(step) + ' 的双花括号，最多 24 个变量。', step]
        for (const field of fields) {
          const path = field.split('.')
          const root = path.shift()
          if ((root === 'from' ? !parents.includes(path.shift()) : root !== 'input') ||
              field.length > 160 || path.length > 8 || path.some(p => !/^[\p{L}\p{N}_-]{1,64}$/u.test(p) ||
                ['constructor', '__proto__', 'prototype'].includes(p)))
            return ['节点 ' + idx(step) + ' 的变量路径无效。请使用 input 或与该节点直接相连的上游 ID。', step]
        }
        if (step.conditions?.rules.some(r => r.op !== 'exists' && (!r.value.trim() ||
          (['gt', 'gte', 'lt', 'lte'].includes(r.op) && (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(r.value.trim()) ||
          Math.abs(Number(r.value)) > Number.MAX_SAFE_INTEGER)))))
          return ['请核对节点 ' + idx(step) + ' 的比较值。数值比较请填写普通十进制数。', step]
      }
      if (step.kind !== 'team') continue
      const roles = new Set(step.members.map(m => m.role.trim().toLowerCase()))
      if (roles.size !== step.members.length || roles.has('') || step.members.some(m => !m.task.trim()))
        return ['请为节点 ' + idx(step) + ' 的每个 Agent 填写不同的角色名和完整任务。', step]
    }
    const branch = steps.find(step => routed(step) && step.next.length !== 2)
    if (branch) return ['请连接节点 ' + idx(branch) + (branch.onError ? ' 的成功和异常两条路径。' : ' 的命中和否则两条路径。'), branch]
    if (executionLimit(steps) > 32) return ['展开后最多执行 32 步，请减少子流程、循环或重试次数。']
    if (steps.filter(s => !incoming(steps, s).length).length !== 1)
      return ['需要唯一的起点，请连接孤立节点。']
    if (steps.filter(s => !s.next.length).length !== 1)
      return ['需要唯一的终点，请将分支汇合到同一节点。']
    return []
  }

  function description(step) {
    if (step.kind === 'knowledgeAnswer') return sourceStatus(step)
    if (step.conditions) return describeGroup(step.conditions)
    if (step.onlyOnError) return '仅异常路径复核'
    if (step.kind === 'map') return (step.onError ? '带异常分支 · ' : '') + step.instruction
    if (step.kind === 'branch') return '包含 “' + step.instruction.trim() + '”'
    if (step.kind === 'team') return step.members.length + ' 人协作 · ' + step.members.map(m => m.role).join(' / ')
    if (step.kind === 'retrieve' && step.source === 'library') return '企业知识库 · ' + (step.instruction.trim() || '上一步输出')
    if (step.kind === 'subflow') return step.steps.length + ' 个节点 · 只读副本'
    if (step.repeat > 1) return '最多 ' + step.repeat + ' 轮 · ' + step.instruction.trim()
    if (step.retries || step.onError) return [step.retries && '重试 ' + step.retries + ' 次', step.onError && '异常分支'].filter(Boolean).join(' · ')
    if (step.kind === 'plugin') return allowed.find(p => p.id === step.plugin)?.name || '插件不可用'
    return step.instruction.trim() || kinds[step.kind][0]
  }

  function changeSettings(change) {
    remember()
    change()
    changed()
    refresh()
  }

  function iterationControls(step) {
    const panel = div('fd-options')
    const agent = step.kind === 'agent'
    const value = agent ? step.repeat ?? 1 : step.retries ?? 0
    const choices = node('select')
    for (const n of agent ? [1, 2, 3, 4] : [0, 1, 2]) {
      choices.add(new Option(agent ? (n === 1 ? '仅执行 1 轮' : '最多 ' + n + ' 轮')
        : n === 0 ? '不重试' : '最多重试 ' + n + ' 次', String(n)))
    }
    choices.value = String(value)
    choices.disabled = !editable
    choices.onchange = () => changeSettings(() => {
      const n = Number(choices.value)
      if (agent) {
        if (n === 1) {
          delete step.repeat
          delete step.until
        } else step.repeat = n
      } else if (n) step.retries = n
      else delete step.retries
    })
    if (!agent) {
      const source = node('select')
      source.add(new Option('宿主默认', ''))
      source.add(new Option('企业知识库', 'library'))
      source.value = step.source ?? ''
      source.disabled = !editable
      source.onchange = () => changeSettings(() => {
        if (source.value) step.source = source.value
        else delete step.source
      })
      panel.append(node('label', 'field', '检索来源', source))
      if (step.source === 'library') panel.append(hint('按当前用户权限检索企业资料。未命中时不会改用宿主默认来源。'))
    }
    panel.append(node('label', 'field', agent ? '循环次数' : '检索繁忙时', choices))
    if (agent) {
      if (value > 1) {
        const until = node('input')
        until.maxLength = 80
        until.readOnly = !editable
        until.value = step.until ?? ''
        until.placeholder = '留空则执行全部轮次'
        until.oninput = () => {
          if (until.value.trim()) step.until = until.value.trim()
          else delete step.until
          changed()
        }
        panel.append(node('label', 'field', '输出包含以下文本时结束', until),
          hint('下一轮使用上一轮输出。正式运行按实际调用计费，试运行只拼接提示词。'))
      }
    } else {
      panel.append(hint('无命中或重试后仍繁忙可走异常路径。授权、预算和取消等错误直接停止。'))
      fallbackButton(step, panel)
    }
    return panel
  }

  function fallbackButton(step, panel) {
    if (editable) {
      const action = button(step.onError ? '关闭异常分支' : step.next.length === 2 ? '将两路改为成功与异常' : '添加异常分支', () => {
        if (!step.onError && step.next.length < 2) return append('fallback')
        changeSettings(() => {
          if (step.onError) {
            missingTrue.delete(step.id)
            delete step.onError
          } else step.onError = true
        })
      }, 'compact')
      action.disabled = step.onError ? step.next.length > 1 : step.next.length > 2
      panel.append(action)
      if (action.disabled) panel.append(hint(step.onError ? '关闭前先断开一条路径，保留的连线将用于成功结果。' : '请先将连线减至两条。'))
      else if (!step.onError && step.next.length < 2) panel.append(hint('将插入两条示例路径并汇合，请核对后续步骤。'))
    }
  }

  function selectOption(choices, current, onChange) {
    const picker = node('select')
    for (const [key, label] of Object.entries(choices)) picker.add(new Option(label, key))
    picker.value = current
    picker.disabled = !editable
    picker.onchange = () => changeSettings(() => onChange(picker.value))
    return picker
  }

  function ruleControls(step, instruction, update) {
    const panel = div('fd-options fd-rules')
    const mode = selectOption({ keyword: '包含关键词', all: '满足全部条件', any: '满足任一条件' },
      step.conditions?.mode ?? 'keyword', value => {
        if (value === 'keyword') {
          step.instruction = step.conditions.rules[0].value
          delete step.conditions
        } else {
          if (step.instruction.length > 160) return flash('请先将关键词缩短到 160 个字符以内，再切换为条件组。', true)
          step.conditions ??= { rules: [{ field: 'input', op: 'contains', value: step.instruction }] }
          step.conditions.mode = value
          step.instruction = ''
        }
      })
    panel.append(node('label', 'field', '分支判断', mode))
    if (!step.conditions) {
      panel.append(node('label', 'field', '输入包含（必填）', instruction))
      return panel
    }
    const { rules } = step.conditions
    panel.append(hint('例如，input.amount 大于等于 1000。数字比较要求两侧均为有效十进制数。'))
    for (const [i, rule] of rules.entries()) {
      const field = node('input')
      field.value = rule.field
      field.maxLength = 160
      field.placeholder = 'input 或 input.amount'
      field.readOnly = !editable
      field.oninput = () => { rule.field = field.value; update() }
      const comparison = selectOption(operators, rule.op, op => {
        rule.op = op
        if (op === 'exists') rule.value = ''
      })
      const value = node('input')
      value.value = rule.value
      value.maxLength = 160
      value.placeholder = '比较值'
      value.readOnly = !editable
      value.oninput = () => { rule.value = value.value; update() }
      const remove = editable && rules.length > 1 ? button('移除', () => changeSettings(() => rules.splice(i, 1)), 'plain fd-cut') : null
      panel.append(div('fd-rule', div('fd-row', node('strong', '', '条件 ' + (i + 1)), remove),
        node('label', 'field', '字段路径', field),
        div('fd-pair', node('label', 'field', '运算符', comparison),
          rule.op === 'exists' ? null : node('label', 'field', '比较值', value))))
    }
    if (rules.length < 6 && editable) panel.append(button('添加条件', () => changeSettings(() =>
      rules.push({ field: 'input', op: 'eq', value: '' })), 'compact'))
    return panel
  }

  function mappingControls(step, instruction, update) {
    const tokens = div('fd-actions')
    for (const key of ['input', ...incoming(steps, step).map(s => 'from.' + s.id)]) {
      const insert = button('{{' + key + '}}', () => {
        const text = insert.textContent
        if (instruction.value.length + text.length - (instruction.selectionEnd - instruction.selectionStart) > 600)
          return flash('模板最长 600 个字符。', true)
        remember()
        instruction.setRangeText(text, instruction.selectionStart, instruction.selectionEnd, 'end')
        instruction.focus()
        step.instruction = instruction.value
        update()
      }, 'compact')
      insert.disabled = !editable
      tokens.append(insert)
    }
    const panel = div('fd-options fd-mapping', node('strong', '', '插入上游变量'), tokens,
      hint('input 是当前输入，可用 {{input.amount}} 读取 JSON 字段。from 只读直接上游的输出。'),
      hint('字段缺失、为空或类型不支持时默认停止。可将异常连到复核节点。'))
    fallbackButton(step, panel)
    return panel
  }

  function reviewControls(step) {
    const mode = selectOption({ all: '每次运行均复核', fallback: '仅异常路径复核' },
      step.onlyOnError ? 'fallback' : 'all', value => {
        if (value === 'fallback') step.onlyOnError = true
        else delete step.onlyOnError
      })
    return div('fd-options', node('label', 'field', '提交复核的时机', mode),
      hint(step.onlyOnError ? '只有命中映射或检索的异常路径才创建审批单。正常结果直接返回。' :
        '每次执行至此都会创建审批单。试运行只预览结果。'))
  }

  function snapshotControls(step) {
    const panel = div('fd-options')
    if (editable) {
      const select = node('select')
      select.add(new Option('保留当前副本', ''))
      const candidates = sources()
      for (const item of candidates) select.add(new Option(name(item) + ' · ' + item.id, item.id))
      select.disabled = !candidates.length
      select.onchange = () => {
        const source = candidates.find(item => item.id === select.value)
        if (source) changeSettings(() => copySteps(step, source))
      }
      panel.append(node('label', 'field', '从已保存草稿替换副本', select))
    }
    panel.append(node('details', '', node('summary', '', '查看副本 · ' + step.steps.length + ' 个节点'), snapshotRows(step.steps)))
    return panel
  }

  function assignments(step, update) {
    const area = div('fd-team-roles')
    const add = button('添加角色', () => changeSettings(() => {
      let n = 1
      while (step.members.some(m => m.id === 'role-' + n)) n++
      step.members.push({ id: 'role-' + n, role: '', task: '' })
    }), 'compact', 'plus')
    add.disabled = step.members.length >= 4
    area.append(div('fd-row', node('strong', '', '任务分派 · ' + step.members.length + ' / 4'), editable ? add : null))
    for (const [i, member] of step.members.entries()) {
      const role = node('input')
      role.maxLength = 40
      role.value = member.role
      role.readOnly = !editable
      role.placeholder = '例如，合规专员'
      role.oninput = () => { member.role = role.value; update() }
      const task = node('textarea')
      task.maxLength = 600
      task.rows = 2
      task.value = member.task
      task.readOnly = !editable
      task.placeholder = '说明此角色需要完成的任务'
      task.oninput = () => { member.task = task.value; update() }
      const remove = button('移除', () => changeSettings(() => step.members.splice(i, 1)), 'plain fd-cut')
      remove.setAttribute('aria-label', '移除角色 ' + (i + 1))
      area.append(div('fd-options',
        div('fd-row', node('code', '', member.id), editable && step.members.length > 2 ? remove : null),
        node('label', 'field', '角色 ' + (i + 1), role),
        node('label', 'field', '任务 ' + (i + 1), task)))
    }
    area.append(hint('每次完整运行调用 ' + step.members.length + ' 个角色和 1 个汇总 Agent，按实际用量计费。'))
    return area
  }

  function configure() {
    const step = steps[active]
    const [title, note] = kinds[step.kind]
    const label = node('input')
    label.maxLength = 40
    label.value = step.label
    label.readOnly = !editable
    const instruction = node('textarea')
    instruction.maxLength = 600
    instruction.rows = 2
    instruction.value = step.instruction
    instruction.readOnly = !editable
    instruction.placeholder = step.kind === 'agent' ? '说明要完成的任务、输出格式和约束' : '补充说明（可选）'
    if (step.kind === 'branch') instruction.placeholder = '例如，退款'
    if (step.kind === 'team') instruction.placeholder = '说明如何整合各角色的结论'
    if (step.kind === 'map') {
      instruction.rows = 3
      instruction.placeholder = '例如，申请金额 {{input.amount}} 元'
    }
    const labels = {
      map: '输出模板', team: '汇总指令（必填）', branch: '输入包含（必填）', retrieve: '固定检索词（可选）',
      agent: '执行指令（必填）', plugin: '插件指令（可选）', review: '复核说明（可选）',
      knowledgeAnswer: '回答指令（可选）',
    }
    if (step.kind === 'retrieve') instruction.placeholder = '留空时使用上一步输出'
    if (step.kind === 'plugin') instruction.placeholder = '仅当宿主插件支持指令时生效'
    const field = (name, control) => node('label', 'field', name, control)
    const update = () => {
      const card = board.querySelectorAll('.fd-step')[active]
      card.querySelector('strong').textContent = step.label || title
      card.querySelector('small').textContent = description(step)
      changed()
    }
    label.oninput = () => { step.label = label.value; update() }
    instruction.oninput = () => { step.instruction = instruction.value; update() }
    inspector.replaceChildren(
      div('fd-row', node('h2', '', '节点配置'), hint('节点 ' + (active + 1) + ' · ' + title)),
      hint(note), field('节点名称', label),
    )
    if (step.kind === 'plugin') {
      const picker = node('select')
      picker.disabled = !editable
      if (!allowed.some(p => p.id === step.plugin))
        picker.add(new Option('插件不可用，请重新选择', ''))
      for (const p of allowed) picker.add(new Option(p.name + ' · ' + p.version, p.id))
      picker.value = allowed.some(p => p.id === step.plugin) ? step.plugin : ''
      picker.onchange = () => { step.plugin = picker.value; update() }
      inspector.append(field('已授权插件', picker), link('管理插件', 'plugins'))
    }
    if (step.kind === 'knowledgeAnswer' && editable) {
      const source = node('select', 'fd-source-select')
      const choices = knowledgeSources()
      const empty = !choices.length ? '此应用暂无可用知识来源' :
        step.knowledgeRef && !knowledgeSource(step) ? '原来源不可用，请重新选择' : '请选择知识来源'
      source.add(new Option(empty, ''))
      for (const choice of choices) {
        const label = choices.some(other => other.ref !== choice.ref && other.name === choice.name)
          ? choice.name + ' (' + choice.ref + ')' : choice.name
        source.add(new Option(label + ' · 来源版本 v' + choice.revision, choice.ref))
      }
      source.value = knowledgeSource(step)?.ref ?? ''
      source.disabled = !choices.length
      source.onchange = () => {
        changeSettings(() => { step.knowledgeRef = source.value })
        inspector.querySelector('.fd-source-select').focus({ preventScroll: true })
      }
      inspector.append(field('知识来源', source))
      const lookups = expenseLookups(state, app.id)
      if (lookups.length || step.lookup) {
        const selector = node('select')
        selector.add(new Option('仅回答知识问题', ''))
        for (const row of lookups)
          selector.add(new Option(row.name + ' · ' + row.plugin, row.plugin))
        if (step.lookup && !lookups.some(row => row.plugin === step.lookup))
          selector.add(new Option('原连接器不可用，请重新选择', step.lookup))
        selector.value = step.lookup ?? ''
        selector.onchange = () => changeSettings(() => {
          if (selector.value) step.lookup = selector.value
          else delete step.lookup
        })
        inspector.append(field('附加查询（可选）', selector))
      }
      inspector.append(step.lookup ? hint('员工在专用字段填单号。回执单独显示，不传给模型。')
        : lookups.length ? hint('选择已批准的连接器，允许员工同时查询本人单据。')
          : node('small', '', '如需查询本人单据，请先在', link('连接器市场', 'connectors'), '批准连接器。'))
      if (state.publishOrigin && app.published && !state.policy?.paused &&
          state.apps.some(row => row.id === app.id && row.enabled)) {
        const trialLink = node('a', 'link', '用员工身份打开已发布版', icon('next'))
        trialLink.href = employeeUrl(state, app)
        trialLink.target = '_blank'
        trialLink.rel = 'noopener noreferrer'
        inspector.append(trialLink)
      } else inspector.append(node('small', '', '发布后可在', link('发布中心', 'releases'), '打开员工应用。'))
    }
    if (step.kind === 'team') inspector.append(assignments(step, update))
    if (step.kind === 'subflow') inspector.append(snapshotControls(step))
    else if (step.kind === 'branch') inspector.append(ruleControls(step, instruction, update))
    else inspector.append(field(labels[step.kind], instruction))
    if (step.kind === 'map') inspector.append(mappingControls(step, instruction, update))
    if (step.kind === 'review') inspector.append(reviewControls(step))
    if (step.kind === 'retrieve' || step.kind === 'agent') inspector.append(iterationControls(step))
    inspector.append(edges(step))
    if (editable) {
      const remove = button('删除节点', () => removeStep(step), 'fd-remove')
      remove.disabled = steps.length === 1
      inspector.append(div('fd-actions', hint('ID · ' + step.id), remove))
      if (!state.apps.find(a => a.id === app.id)?.enabled)
        inspector.append(div('fd-note', '应用已停用。发布前请先在', link('应用与预算', 'apps'), '中启用。'))
    }
  }

  function valid() {
    const [message, step] = problem()
    if (!message) return true
    linkMode(null)
    if (step) choose(steps.indexOf(step))
    flash(message, true)
    return false
  }
  async function request(action) {
    if (!editable || locked || !valid()) return
    linkMode(null)
    locked = editor.disabled = true
    try {
      await action()
    } catch (error) {
      if (root.isConnected) flash(error.message || '未取得操作结果，请稍后重试。', true)
    } finally {
      locked = editor.disabled = false
    }
  }
  function submit(publish) {
    return request(() => {
      if (publish && knowledgeDraft()) {
        const source = knowledgeSource(steps[0])
        const model = state.models.providers.find(item => item.id === state.models.provider)
        if (app.knowledgeModelReady === false || !model) return
        if (!window.confirm('将为「' + name(app) + '」发布新的应用版本，绑定「' + source.name +
          '」v' + source.revision + '。检索到的片段会发送到「' + model.name + ' · ' + model.model + '」。继续发布？')) return
      }
      return apply({ type: 'flow', id: app.id, steps, publish })
    })
  }
  function traceItem({ id, label, kind, output, children, route }, i) {
    return node('details', '', node('summary', '', (i + 1) + ' · ' + label + ' · ' + kinds[kind][0] + ' · ' + id + (route ? ' · ' + routes[route] : '')),
      node('p', '', output), ...(children ?? []).map(traceItem))
  }
  function simulate() {
    if (knowledgeDraft()) {
      const step = steps.find(item => item.kind === 'knowledgeAnswer')
      trace.replaceChildren(node('strong', '', '受保护知识问答 · 运行示意'),
        node('p', '', (step ? sourceStatus(step) + '。' : '') +
          '员工提交问题后，已发布版本按成员权限读取资料。回答下方显示引用 ID 和资料版本。'))
      trace.scrollIntoView({ block: 'nearest' })
      return
    }
    const input = trial.value.trim()
    if (!input) {
      trial.focus()
      return flash('请输入试运行内容。', true)
    }
    return request(async () => {
      clearTrace()
      trace.append(hint('正在处理…'))
      try {
        const result = await run({ id: app.id, steps, input })
        if (!root.isConnected) return
        const ran = new Set(result.trace.map(step => step.id))
        steps.forEach((s, i) => cards.children[i].classList.add(ran.has(s.id) ? 'fd-ran' : 'fd-skipped'))
        trace.replaceChildren(node('strong', '', '最终输出 · 已执行 ' + ran.size + ' / ' + steps.length + ' 节点'), node('p', '', result.output),
          ...result.trace.map(traceItem))
        trace.scrollIntoView({ block: 'nearest' })
      } catch (error) {
        trace.replaceChildren()
        throw error
      }
    })
  }
  open(app)
  return root
}
