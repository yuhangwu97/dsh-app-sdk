// Only the mounted editor owns unsaved inputs and trial results. Never persist them across tenants.
const kinds = {
  retrieve: ['知识检索', '默认用上一步输出检索。填写固定检索词后将改用该词，最多取 3 条。', 'M4 4h11v5M4 4v16h8M7 8h4M7 12h2m9 6 3 3m-1-7a4 4 0 1 1-8 0 4 4 0 0 1 8 0'],
  agent: ['Agent', '把上一步输出和节点指令组合成提示词。', 'M10 4q0 8 8 8-8 0-8 8 0-8-8-8 8 0 8-8Zm9-2v6m-3-3h6m-3 11v5m-2.5-2.5h5'],
  plugin: ['调用插件', '使用上一步输出。试运行只执行内置插件，外部插件会显示占位说明。', 'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4'],
  review: ['人工复核', '将结果交给人工复核，只能放在流程末尾。', 'M12 2 4 6v5q0 7 8 11 8-4 8-11V6Zm-4 9 3 3 5-6'],
}

const samples = {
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
  trial.oninput = () => trace.replaceChildren()
  const sample = button('填入示例', () => {
    trial.value = samples[app.template] ?? samples.policy
    trace.replaceChildren()
    trial.focus()
  }, 'plain')
  const preview = button('试运行', simulate, 'compact')
  preview.prepend(symbol('M6 4v16l14-8Z'))
  const save = button('保存草稿', () => submit(false))
  const publish = button('发布', () => submit(true), 'primary', 'check')
  const reset = button('撤销修改', () => {
    if (!dirty || window.confirm('放弃本次未保存的修改？')) open(app)
  }, 'plain')
  const download = button('导出 JSON', () => {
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
      hint('使用当前画布。Agent 仅生成提示词，人工复核不发起审批。'), trace))
  }
  const editor = node('fieldset', 'fd-editor panel', toolbar, div('fd-layout', board, rail))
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
    steps = structuredClone(app.steps)
    active = 0
    dirty = false
    trial.value = ''
    trace.replaceChildren()
    refresh()
  }

  function publishedVersion() {
    if (!app.publishedSteps) return null
    const release = node('details', 'fd-release',
      node('summary', '', '发布版本 v' + app.revision + (app.published ? '' : ' · 插件授权待核对')))
    const rows = node('ol')
    for (const step of app.publishedSteps)
      rows.append(node('li', '', step.label, hint([kinds[step.kind][0], step.plugin, step.instruction].filter(Boolean).join(' · '))))
    release.append(rows)
    if (editable) release.append(button('将此版本载入画布', () => {
      if (dirty && !window.confirm('载入发布版将放弃未保存的修改，是否继续？')) return
      steps = structuredClone(app.publishedSteps)
      active = 0
      changed()
      refresh()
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
    save.disabled = !dirty
    publish.disabled = !enabled || (!dirty && released)
    publish.title = !enabled ? '先在应用与预算中启用应用' : '使用当前画布更新发布版本'
  }

  function changed() {
    dirty = true
    trace.replaceChildren()
    updateStatus()
  }

  function refresh() {
    updateStatus()
    paint()
    configure()
  }

  function choose(index) {
    active = index
    for (const [i, card] of board.querySelectorAll('.fd-step').entries())
      card.setAttribute('aria-pressed', String(i === index))
    configure()
    if (matchMedia('(max-width: 720px)').matches) inspector.scrollIntoView({ block: 'nearest' })
  }

  function move(from, to) {
    if (!editable || locked || from === to || !steps[from] || !steps[to]) return
    if (steps[from].kind === 'review' || steps[to].kind === 'review')
      return flash('人工复核必须保留在最后一步。', true)
    const [step] = steps.splice(from, 1)
    steps.splice(to, 0, step)
    active = to
    changed()
    refresh()
  }

  function append(kind) {
    if (steps.length >= 8 || locked || !editable) return
    const step = { kind, label: kinds[kind][0], instruction: '' }
    if (kind === 'plugin') step.plugin = allowed[0].id
    active = steps.length - (steps.at(-1).kind === 'review' ? 1 : 0)
    steps.splice(active, 0, step)
    changed()
    refresh()
    inspector.querySelector(kind === 'agent' ? 'textarea' : 'input').focus()
  }

  function paint() {
    const palette = div('fd-palette')
    const count = hint(steps.length + ' / 8 个节点')
    board.replaceChildren(div('fd-row', node('h2', '', '执行流程'), count))
    if (editable) {
      for (const [kind, [title,, path]] of Object.entries(kinds)) {
        const add = button(title, () => append(kind), 'fd-add fd-' + kind)
        add.prepend(symbol(path))
        add.setAttribute('aria-label', '添加' + title)
        const reason = steps.length >= 8 ? '最多 8 个节点' :
          kind === 'plugin' && !allowed.length ? '请先授权可用插件' :
          kind === 'review' && steps.at(-1).kind === 'review' ? '已添加人工复核' : ''
        add.disabled = !!reason
        add.title = reason || '添加' + title
        palette.append(add)
      }
      board.append(palette, !allowed.length ? link('去插件中心授权', 'plugins') :
        hint('点击上方按钮添加节点，拖动卡片调整顺序。'))
    }
    const flow = div('fd-flow', node('span', 'fd-end', '输入'))
    let origin = null
    steps.forEach((step, index) => {
      const [title,, path] = kinds[step.kind]
      const detail = hint(description(step))
      const text = node('span', 'fd-text', node('strong', '', step.label || title), detail)
      const card = button('', () => choose(index), 'fd-step fd-' + step.kind)
      card.setAttribute('aria-pressed', String(active === index))
      card.append(node('span', 'fd-glyph', symbol(path)), text,
        node('span', 'fd-index', String(index + 1).padStart(2, '0')))
      if (editable && step.kind !== 'review') {
        card.draggable = true
        card.ondragstart = e => {
          origin = index
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(index + 1))
        }
        card.ondragend = () => {
          origin = null
          for (const target of flow.querySelectorAll('.fd-over')) target.classList.remove('fd-over')
        }
        card.ondragover = e => {
          if (origin == null || origin === index) return
          e.preventDefault()
          card.classList.add('fd-over')
        }
        card.ondragleave = e => {
          if (!card.contains(e.relatedTarget)) card.classList.remove('fd-over')
        }
        card.ondrop = e => {
          e.preventDefault()
          move(origin, index)
        }
      }
      flow.append(div('fd-connector'), card)
    })
    flow.append(div('fd-connector'), node('span', 'fd-end', '输出'))
    board.append(flow)
    const version = publishedVersion()
    if (version) board.append(version)
  }

  function description(step) {
    if (step.kind === 'plugin') return allowed.find(p => p.id === step.plugin)?.name || '插件不可用'
    return step.instruction.trim() || kinds[step.kind][0]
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
    instruction.rows = 4
    instruction.value = step.instruction
    instruction.readOnly = !editable
    instruction.placeholder = step.kind === 'agent' ? '说明要完成的任务、输出格式和约束' : '补充说明（可选）'
    const labels = { retrieve: '固定检索词（可选）', agent: '执行指令（必填）', plugin: '插件指令（可选）', review: '复核说明（可选）' }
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
      div('fd-row', node('h2', '', '节点配置'), hint('第 ' + (active + 1) + ' 步 · ' + title)),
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
    inspector.append(field(labels[step.kind], instruction))
    if (editable) {
      const up = button('上移', () => move(active, active - 1))
      const down = button('下移', () => move(active, active + 1))
      up.disabled = !active || step.kind === 'review'
      down.disabled = !steps[active + 1] || steps[active + 1].kind === 'review'
      const remove = button('删除节点', () => {
        steps.splice(active, 1)
        active = Math.min(active, steps.length - 1)
        changed()
        refresh()
      }, 'fd-remove')
      remove.disabled = steps.length === 1
      inspector.append(div('fd-actions', up, down, remove))
      if (!state.apps.find(a => a.id === app.id)?.enabled)
        inspector.append(div('fd-note', '应用已停用。发布前请先在', link('应用与预算', 'apps'), '中启用。'))
    }
  }

  function valid() {
    const index = steps.findIndex(step =>
      !step.label.trim() || (step.kind === 'agent' && !step.instruction.trim()) ||
      (step.kind === 'plugin' && !allowed.some(p => p.id === step.plugin)))
    if (index < 0) return true
    choose(index)
    const step = steps[index]
    const field = !step.label.trim() ? 'input' : step.kind === 'plugin' ? 'select' : 'textarea'
    inspector.querySelector(field).focus()
    flash('请补全第 ' + (index + 1) + ' 步的名称、指令或授权插件。', true)
    return false
  }
  async function request(action) {
    if (!editable || locked || !valid()) return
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
    return request(() => apply({ type: 'flow', id: app.id, steps, publish }))
  }
  function simulate() {
    const input = trial.value.trim()
    if (!input) {
      trial.focus()
      return flash('请输入试运行内容。', true)
    }
    return request(async () => {
      trace.replaceChildren(hint('正在处理…'))
      try {
        const result = await run({ id: app.id, steps, input })
        if (!root.isConnected) return
        trace.replaceChildren(node('strong', '', '最终输出'), node('p', '', result.output),
          ...result.trace.map(({ label, kind, output }, i) =>
            node('details', '', node('summary', '', (i + 1) + ' · ' + label + ' · ' + kinds[kind][0]), node('p', '', output))))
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
