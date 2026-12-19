import { appKnowledgeSources, expenseLookups, hasKnowledgeAnswer, knowledgeFlowProblem } from './designer.js'

const agentNodes = (steps = []) => steps.flatMap((step, index) => step.kind === 'agent' ? [{ step, index }] : [])
const stepLabel = ({ step, index }) => `第 ${index + 1} 步 · ${step.label}`
const revisionLabel = revision => 'v' + revision

export function promptCenter(ctx) {
  const { state, node, button, field, admin, edit, select, selected } = ctx
  const div = (cls, ...children) => node('div', cls, ...children)
  const text = (tag, value, cls = '') => {
    const element = node(tag, cls)
    element.textContent = value
    return element
  }
  const small = value => text('small', value)
  if (!admin()) return div('panel empty', '请使用租户管理员账号管理 Prompt。')

  const prompts = [...(state.prompts ?? [])].sort((a, b) => (b.versions[0]?.revision ?? 0) - (a.versions[0]?.revision ?? 0))
  const { installed, grants } = state.studio
  let prompt = prompts[0]
  let version = prompt?.versions[0]
  let app = installed.find(item => item.id === selected) ?? installed[0]
  let stepIndex
  if (app) select(app.id)

  const list = div('prompt-list')
  const search = node('input')
  search.type = 'search'
  search.placeholder = '搜索名称或 ID'
  search.setAttribute('aria-label', '搜索 Prompt')
  search.oninput = renderList
  const create = button('新建 Prompt', () => savePrompt(), 'primary')
  create.disabled = prompts.length >= 64
  const library = node('aside', 'panel prompt-library',
    div('prompt-row', node('h2', '', 'Prompt 库'), small(`${prompts.length} / 64`)),
    search, list, create)
  const detail = node('section', 'panel prompt-panel')
  const application = node('section', 'panel prompt-panel')
  const usage = div('prompt-usage')
  const content = div('prompt-content', detail, application)

  function picker(items, label, index = 0) {
    const input = node('select', '', ...items.map(item => text('option', label(item))))
    input.selectedIndex = index
    return input
  }

  function noteInput() {
    const input = node('input')
    return [input, field('版本备注（可选）', input, '最多 160 字。')]
  }

  function readNote(input) {
    const note = input.value.trim()
    if (note.length > 160 || /\p{Cc}/u.test(input.value)) throw Error('备注最多 160 字，请移除控制字符。')
    return note
  }

  function savePrompt(item, source) {
    const id = node('input')
    id.value = item?.id ?? ''
    id.maxLength = 64
    id.readOnly = !!item
    id.required = true
    const name = node('input')
    name.value = item?.name ?? source?.step.label ?? ''
    name.readOnly = !!item
    name.required = true
    const instruction = node('textarea', 'prompt-input')
    instruction.value = item?.versions[0].instruction ?? source?.step.instruction ?? ''
    instruction.rows = 6
    instruction.required = true
    const [note, noteField] = noteInput()
    edit(item ? '编辑为新版' : '新建 Prompt', [
      source && div('detail', small(`${app.name} · ${stepLabel(source)}`)),
      field('Prompt ID', id, item ? undefined : '1–64 位英文字母、数字、下划线或短横线。'),
      field('名称', name, item ? undefined : '1–64 字。'),
      field('指令', instruction, '去除首尾空白后须有 1–600 字。'), noteField,
    ].filter(Boolean), () => {
      const title = item?.name ?? name.value.trim()
      const body = instruction.value.trim()
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id.value)) throw Error('请核对 Prompt ID 格式。')
      if (!item && prompts.some(row => row.id === id.value)) throw Error('此 Prompt ID 已存在，请使用其他 ID。')
      if (!title || title.length > 64 || /\p{Cc}/u.test(name.value))
        throw Error('名称须有 1–64 字，请移除控制字符。')
      if (!body || body.length > 600) throw Error('指令须有 1–600 字。')
      if (body === item?.versions[0].instruction.trim()) throw Error('指令与最新版相同。')
      return { type: 'promptSave', id: id.value, name: title, instruction: body, note: readNote(note) }
    }, item ? '保存新版' : '创建 Prompt')
  }

  function diff(before, after, from, to) {
    if (before === after) return div('prompt-note', '两份指令内容相同。')
    // Highlight the changed span while keeping both instructions visible in full.
    const a = Array.from(before)
    const b = Array.from(after)
    const limit = Math.min(a.length, b.length)
    let start = 0
    let end = 0
    while (start < limit && a[start] === b[start]) start++
    while (end < limit - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
    const side = (chars, label, cls) => {
      const stop = chars.length - end
      const body = text('pre', chars.slice(0, start).join(''), 'prompt-body')
      if (stop > start) body.append(text('mark', chars.slice(start, stop).join('')))
      body.append(text('span', chars.slice(stop).join('')))
      if (!chars.length) body.append(small('空指令'))
      return div('prompt-diff-side ' + cls, text('strong', label), body)
    }
    return div('prompt-diff', side(a, from, 'prompt-before'), side(b, to, 'prompt-after'))
  }

  function restorePrompt(item, source) {
    const [note, noteField] = noteInput()
    edit('还原 Prompt 历史版本', [
      div('detail', text('strong', `${item.name} · ${revisionLabel(source.revision)}`),
        small('将历史指令追加为一个新版本。')),
      text('pre', source.instruction, 'prompt-body'), noteField,
    ], () => ({ type: 'promptRestore', id: item.id, revision: source.revision, note: readNote(note) }), '确认还原为新版')
  }

  function renderList(focus = false) {
    const term = search.value.trim().toLowerCase()
    const matches = prompts.filter(item => `${item.name} ${item.id}`.toLowerCase().includes(term))
    list.replaceChildren(...matches.map(item => {
      const row = button('', () => {
        prompt = item
        version = item.versions[0]
        renderList(true)
        renderDetail()
        renderUsage()
      }, 'prompt-item')
      row.setAttribute('aria-pressed', String(item === prompt))
      row.append(text('strong', item.name), small(item.id))
      return row
    }))
    if (!matches.length) list.append(small(term ? '没有匹配的 Prompt。' : '还没有 Prompt。'))
    if (focus === true) list.querySelector('[aria-pressed="true"]')?.focus()
  }

  function renderDetail() {
    if (!prompt || !version) {
      detail.replaceChildren(node('h2', '', '版本'), small('创建 Prompt 后即可管理历史版本。'))
      return
    }
    const [latest] = prompt.versions
    const versions = picker(prompt.versions, item => revisionLabel(item.revision) + (item === latest ? ' · 最新' : ''),
      prompt.versions.indexOf(version))
    versions.onchange = () => {
      version = prompt.versions[versions.selectedIndex]
      renderDetail()
      detail.querySelector('select').focus()
      renderUsage()
    }
    const restore = version !== latest && button('还原为新版', () => restorePrompt(prompt, version), 'compact')
    const same = version.instruction.trim() === latest.instruction.trim()
    if (restore) restore.disabled = same
    const date = text('time', new Date(version.at).toLocaleString('zh-CN'))
    date.dateTime = version.at
    detail.replaceChildren(
      div('prompt-row', div('', text('h2', prompt.name), small(prompt.id)),
        button('编辑为新版', () => savePrompt(prompt), 'compact')),
      div('prompt-row prompt-version', field('查看版本', versions),
        div('prompt-meta', div('prompt-meta-line', date, small(version.actor)),
          version.sourceRevision == null ? null : small('还原自 ' + revisionLabel(version.sourceRevision))), restore || null),
      ...(version.note ? [text('p', version.note, 'prompt-version-note')] : []),
      text('pre', version.instruction, 'prompt-body'))
    if (restore && same) detail.append(small('此版本与最新版内容相同。'))
    const others = prompt.versions.filter(item => item !== version)
    if (others.length) {
      const baseline = picker(others, item => revisionLabel(item.revision))
      const comparison = div('prompt-comparison')
      const show = () => {
        const base = others[baseline.selectedIndex]
        comparison.replaceChildren(diff(base.instruction.trim(), version.instruction.trim(),
          revisionLabel(base.revision) + ' · 对比版本', revisionLabel(version.revision) + ' · 当前查看'))
      }
      baseline.onchange = show
      show()
      detail.append(node('details', 'prompt-history', node('summary', '', '对比历史版本'),
        field('对比版本', baseline), comparison))
    }
    detail.append(small(`已保留 ${prompt.versions.length} / 20 版。超过上限时，最早一版会移出历史。`))
  }

  function renderUsage() {
    if (!app) return
    const stages = [
      ['正式' + (app.publishedSteps ? ' ' + revisionLabel(app.revision) : ''), app.publishedSteps],
      ['灰度' + (app.canary ? ` ${revisionLabel(app.canary.revision)} · ${app.canary.percent}%` : ''), app.canary?.steps],
      ['草稿', app.steps],
    ]
    const body = version?.instruction.trim()
    const status = stages.map(([label, steps]) => {
      const matches = body ? agentNodes(steps).filter(({ step }) => step.instruction.trim() === body) : []
      const message = !steps ? '暂无快照' : !body ? '请选择 Prompt 版本' : !matches.length ? '无匹配节点' :
        matches.map(stepLabel).join('、')
      return div('prompt-stage', div('prompt-row', text('strong', label), matches.length
        ? text('span', `${matches.length} 处匹配`, 'badge') : null), small(message))
    })
    const targets = agentNodes(app.steps)
    const target = targets.find(item => item.index === stepIndex) ?? targets[0]
    const controls = div('prompt-target')
    if (target) {
      const input = picker(targets, stepLabel, targets.indexOf(target))
      const fromDraft = button('从此节点新建 Prompt', () => savePrompt(undefined, targets[input.selectedIndex]), 'compact')
      fromDraft.disabled = create.disabled
      const apply = button('预览写入草稿', () => applyPrompt(app, targets[input.selectedIndex]), 'compact')
      const hint = small('')
      const update = () => {
        const { step, index } = targets[input.selectedIndex]
        stepIndex = index
        const same = body === step.instruction.trim()
        apply.disabled = !version || same || !!app.canary
        hint.textContent = app.canary ? '请先完成全量发布或撤回灰度，再写入草稿。' :
          !version ? '请选择要写入的 Prompt 版本。' : same ? '该节点已匹配所选版本。' :
            '确认后仅替换所选草稿节点的指令。'
      }
      input.onchange = update
      update()
      controls.append(field('草稿 Agent 节点', input), div('prompt-row', fromDraft, apply), hint)
    } else controls.append(small('这个应用的草稿没有顶层普通 Agent 节点。'))
    usage.replaceChildren(
      small((version ? `匹配 ${revisionLabel(version.revision)} 指令全文，忽略首尾空白。` : '选择 Prompt 版本后即可查看匹配。') +
        '节点与 Prompt 独立保存。'),
      div('prompt-stages', ...status), controls)
  }

  function applyPrompt(targetApp, target) {
    const id = prompt.id
    const { revision, instruction } = version
    edit('写入应用草稿', [
      div('detail', text('strong', `${targetApp.name} · ${stepLabel(target)}`),
        small(`${prompt.name} · ${revisionLabel(revision)}`)),
      diff(target.step.instruction, instruction, '覆盖前 · 草稿指令', '覆盖后 · Prompt 指令'),
      node('p', 'prompt-note', '只写入这个草稿节点的指令。正式版与灰度版继续使用各自的快照。'),
    ], () => ({ type: 'promptApply', id, revision, app: targetApp.id, index: target.index }), '确认写入草稿')
  }

  function releaseActions(item) {
    const candidate = item.canary
    const live = item.published && state.apps.some(row => row.id === item.id && row.enabled) && !state.policy?.paused
    const formal = item.revision ? '正式 ' + revisionLabel(item.revision) : '未发布'
    const stage = candidate && `灰度 ${revisionLabel(candidate.revision)} · ${candidate.percent}%`
    const warning = '此操作影响整份应用。请先到发布中心核对其他节点和修改。'
    const bindingProblem = steps => hasKnowledgeAnswer(steps) &&
      (knowledgeFlowProblem(steps, appKnowledgeSources(state.studio, item.id), expenseLookups(state, item.id)) ||
        (item.knowledgeModelReady === false ? '请先为应用选择已授权的模型。' : ''))
    const confirm = (title, fields, payload) => edit(title, [
      div('detail', text('strong', item.name), small([formal, stage].filter(Boolean).join(' / '))),
      node('p', 'prompt-note', warning), ...fields,
    ], payload, '确认' + title)
    const actions = div('prompt-actions')
    const panel = div('prompt-release', text('strong', '应用发布操作'), small([formal, stage].filter(Boolean).join(' / ')),
      small('灰度、全量和回滚以整份应用为单位。请核对其他节点和修改。'), actions)
    const steps = candidate?.steps ?? item.steps
    const problem = bindingProblem(steps)
    const missing = !candidate && steps.some(step => step.kind === 'plugin' && !grants.includes(step.plugin))

    if (live && !problem && (candidate ? candidate.current : item.dirty && !missing)) {
      const title = candidate ? '调整灰度比例' : '开始灰度'
      actions.append(button(title, () => {
        const input = node('input')
        input.type = 'number'
        input.min = '1'
        input.max = '99'
        input.required = true
        input.value = String(candidate?.percent ?? 10)
        confirm(title, [node('p', '', candidate ? '调整当前灰度快照的流量比例。' : '冻结已保存的应用草稿并向部分成员开放。'),
          field('灰度比例（1–99%）', input)], () => {
          const percent = Number(input.value)
          if (!Number.isInteger(percent) || percent < 1 || percent > 99) throw Error('请输入 1 到 99 的整数。')
          if (percent === candidate?.percent) throw Error('灰度比例没有变化。')
          return { type: 'rollout', id: item.id, percent }
        })
      }, 'compact'))
      if (candidate) actions.append(button('全量发布', () => confirm('全量发布', [
        text('p', `全量启用 ${revisionLabel(candidate.revision)} 灰度快照，当前草稿保留。`),
      ], () => ({ type: 'promote', id: item.id })), 'compact'))
    }
    if (candidate) actions.append(button('撤回灰度', () => confirm('撤回灰度', [
      node('p', '', '撤回应用的灰度快照，流量回到正式版，当前草稿保留。'),
    ], () => ({ type: 'cancelRollout', id: item.id })), 'compact'))

    const eligible = live && !candidate ? (item.history ?? []).filter(entry => entry.current && !bindingProblem(entry.steps)) : []
    if (eligible.length) actions.append(button('回滚正式版', () => {
      const target = picker(eligible, entry => revisionLabel(entry.revision))
      confirm('回滚正式版', [field('目标历史版本', target), node('p', '', '将所选应用快照以新版本号全量发布，当前草稿保留。')],
        () => ({ type: 'rollback', id: item.id, revision: eligible[target.selectedIndex].revision }))
    }, 'compact'))

    if (!live) panel.append(small('应用须在线且授权有效，才能开始灰度、全量发布或回滚。'))
    else if (problem || missing) panel.append(small(problem || '请先核对草稿中的插件授权。'))
    else if (candidate && !candidate.current) panel.append(small('灰度快照的授权或配置已变化，请核对后撤回灰度。'))
    else if (candidate) panel.append(small('完成全量发布或撤回灰度后，可回滚正式版。'))
    else if (!item.dirty) panel.append(small('草稿有已保存的变更后，可开始灰度。'))
    return panel
  }

  function appLink(label, path) {
    const link = node('a', 'link', label)
    link.href = path
    link.onclick = event => {
      if (!app) return
      select(app.id)
      if (path === '#regressions' && prompt && version && event.button === 0 && !event.defaultPrevented &&
          !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey)
        ctx.selectRegression({ app: app.id, prompt: prompt.id, promptRevision: version.revision })
    }
    return link
  }

  function renderApplication() {
    const heading = div('prompt-row', node('h2', '', '应用草稿与发布'), div('prompt-actions',
      app ? appLink('自动化模型评测', '#regressions') : null, appLink('发布中心', '#releases')))
    if (!app) {
      application.replaceChildren(heading, small('安装应用后即可查看匹配节点并写入草稿。'))
      return
    }
    const apps = picker(installed, item => `${item.name} · ${item.id}`, installed.indexOf(app))
    apps.onchange = () => {
      app = installed[apps.selectedIndex]
      stepIndex = undefined
      select(app.id)
      renderApplication()
      application.querySelector('select').focus()
    }
    application.replaceChildren(heading, field('选择应用', apps), usage, releaseActions(app))
    renderUsage()
  }

  renderList()
  renderDetail()
  renderApplication()
  return div('prompt-center', library, content)
}
