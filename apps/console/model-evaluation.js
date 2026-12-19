const limits = { candidates: 4, samples: 5, length: 1000, calls: 12, history: 20 }
const statuses = { running: '运行中', pending: '待评分', scored: '已评分', failed: '失败' }
const statusClasses = { running: 'waiting', pending: 'pending', scored: 'enabled', failed: 'failed' }
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const cny = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 6 })
const groupName = demo => demo ? '模拟路由' : '真实路由'
const amount = value => !Number.isFinite(value) ? '未知' : value > 0 && value < 0.000001 ? '< ¥0.000001' : cny.format(value)
const metric = (value, unit = '', missing = '未知') => Number.isFinite(value) ? number.format(value) + unit : missing
const canReveal = batch => batch.status === 'scored' ||
  (batch.status === 'failed' && batch.completed === 0 && batch.failed === batch.samples * batch.candidates)
const terminal = batch => ['scored', 'failed'].includes(batch.status)
const activePhases = ['running', 'blind', 'scoring']
const tooLong = text => Array.from(text).length > limits.length
const leaveNotice = '刷新或离开会清除本页的用例和匿名回复，未完成的评分无法恢复。是否继续？'
const reconcileNotice = '请按原批次核对审计与账单，确认前请勿重发。'

// Carry only the history lookup through a Studio refresh that replaces the page DOM.
let historyLookup

export function modelEvaluation({ state, node, button, field, icon, evaluate, refresh, flash }) {
  const root = node('section', 'model-evaluation')
  if (state.role !== 'admin') {
    root.hidden = true
    return root
  }

  const box = (cls, ...children) => node('div', cls, ...children)
  const note = text => node('p', 'mev-note', text)
  const routeLink = () => {
    const link = node('a', 'link', '前往智能路由', icon('next'))
    link.href = '#costs'
    return link
  }
  const apps = new Map(state.apps.map(app => [app.id, app]))
  const appLabel = id => apps.has(id) ? `${apps.get(id).name} · ${id}` : id
  const installed = state.studio.installed
  const paused = state.policy.paused
  const appIssues = new Map(installed.map(app => [app.id, !apps.get(app.id)?.enabled ? '应用已停用'
    : app.published ? '' : app.revision ? '正式发布版本当前不可用' : '尚未正式发布']))
  const routes = new Map(state.models.providers.map(route => [route.id, route]))
  const disabled = new Set(state.models.disabled ?? [])
  const unavailable = (state.modelCatalog?.routes ?? []).filter(route => !routes.has(route.id))
  for (const route of unavailable) routes.set(route.id, { ...route, demo: false })
  const unregistered = new Set(unavailable.map(route => route.id))
  const history = new Map((state.evaluations ?? []).filter(batch => !batch.regression).map(batch => [batch.id, batch]))
  let version = state.version
  let phase = 'draft'
  let batchId
  let uncertainAction
  let refreshing = false

  function option(value, label, disabled = false) {
    const item = node('option', '', label)
    Object.assign(item, { value, disabled })
    return item
  }

  const app = node('select', '', option('', '选择已启用的正式发布应用'), ...installed.map(item => {
    const issue = appIssues.get(item.id)
    return option(item.id, appLabel(item.id) + (issue ? `（${issue}）` : ''), !!issue)
  }))
  app.disabled = !installed.some(item => !appIssues.get(item.id)) || paused
  const group = node('select', '')
  const candidates = node('fieldset', 'mev-candidates', node('legend', '', '候选模型'))
  const choices = box('mev-choices')
  candidates.append(node('small', '', '选择同组的 2 至 4 个模型。'), choices)
  const instruction = node('textarea', '')
  const samples = node('textarea', '')
  for (const input of [instruction, samples]) Object.assign(input, { rows: 3, autocomplete: 'off', spellcheck: false })
  samples.rows = 5
  samples.placeholder = '每行填写一条已脱敏的工单'
  const confirmation = node('input', '')
  confirmation.type = 'checkbox'
  const confirmText = node('span', '')
  const readiness = node('p', 'mev-note')
  readiness.setAttribute('aria-live', 'polite')
  const runError = node('p', 'mev-error')
  runError.role = 'alert'
  const run = node('button', 'primary', '开始评测')
  run.type = 'submit'
  const example = button('填入工单分流示例', () => {
    if ((instruction.value || samples.value) && !window.confirm('用示例替换当前指令和用例？')) return
    instruction.value = '对工单做分流，给出负责团队和紧急程度，各用一句话说明判断依据。信息不足时列出需要补充的问题。'
    samples.value = '部分员工登录时报错，其他员工使用正常。\n同一订单疑似重复扣款，客户要求核实。\n新同事加入项目，需要了解如何申请只读权限。'
    changed()
  }, 'compact')
  const routeNote = box('mev-route-note')
  const runForm = node('form', 'panel mev-panel',
    node('h2', '', '新建评测'),
    box('mev-top-fields', field('应用', app), field('模型分组', group)),
    routeNote, candidates,
    field('评测指令', instruction, '最多 1000 字，留空时仅发送用例。'),
    field('脱敏用例', samples, '一行一条，1 至 5 条，每条 1 至 1000 字。请移除个人信息和业务机密。'),
    box('mev-actions', example),
    readiness,
    node('label', 'mev-confirm', confirmation, confirmText),
    runError, box('mev-actions', run))
  runForm.autocomplete = 'off'

  const stage = node('section', 'panel mev-panel')
  stage.hidden = true
  const search = node('input', '')
  Object.assign(search, { type: 'search', placeholder: '输入批次号', autocomplete: 'off' })
  const refreshButton = button('刷新历史', refreshHistory, 'compact', 'refresh')
  const historyList = box('mev-history')
  const regressionLink = node('a', 'link', '前往自动化模型评测', icon('next'))
  regressionLink.href = '#regressions'
  root.append(
    box('mev-notice', icon('alert'), node('p', '',
      '请在当前页完成评分。样本和回复只在本页临时显示，刷新或离开后历史只保留摘要，未评分批次无法恢复。')),
    box('mev-actions', regressionLink),
    runForm, stage,
    node('section', 'panel mev-panel',
      box('mev-actions mev-history-heading', node('h2', '', '人工盲评历史'), refreshButton),
      note('人工盲评与自动化模型评测共用最近 20 批历史。'),
      field('按批次号查找', search), historyList))

  function routeIssue(route) {
    if (disabled.has(route.id)) return '路由已停用'
    if (unregistered.has(route.id)) return '目录路由当前不可用'
    if (!app.value) return '请先选择应用'
    if (route.apps && !route.apps.includes(app.value)) return '所选应用未获授权'
    return ''
  }

  function selectedRoutes() {
    return Array.from(choices.querySelectorAll('input:checked'), input => routes.get(input.value))
  }

  function updateChoices() {
    const demo = group.value === 'demo'
    const inGroup = [...routes.values()].filter(route => Boolean(route.demo) === demo)
    const eligible = inGroup.filter(route => !routeIssue(route)).length
    const issue = paused ? '企业业务已暂停，暂时无法运行评测。'
      : app.disabled ? '暂无已启用的正式发布应用。'
      : !routes.size ? '暂无模型路由，请先配置并授权模型。'
      : !app.value ? ''
      : eligible < 2 ? `所选应用在${groupName(demo)}中仅有 ${eligible} 条可用路由，评测至少需要 2 条。` : ''
    routeNote.replaceChildren(...(issue ? [note(issue), routeLink()] : []))
    candidates.hidden = !app.value || !inGroup.length
    choices.replaceChildren(...inGroup.map(route => {
      const reason = routeIssue(route)
      const input = node('input', '')
      Object.assign(input, { type: 'checkbox', value: route.id, disabled: paused || !!reason })
      input.onchange = changed
      return node('label', 'mev-choice', input,
        box('', node('strong', '', route.name), node('small', '', `${route.model} · ${route.id}`),
          reason ? node('small', 'mev-reason', reason) : undefined))
    }))
    changed()
  }

  function updateGroups() {
    const available = [...routes.values()].filter(route => !routeIssue(route))
    const simulated = available.filter(route => route.demo).length
    const live = available.length - simulated
    group.replaceChildren(option('real', `真实路由（${live} 条可选）`), option('demo', `模拟路由（${simulated} 条可选）`))
    group.disabled = app.disabled || !routes.size
    group.value = simulated >= 2 || (live < 2 && simulated > live) ? 'demo' : 'real'
    updateChoices()
  }

  function draft() {
    const selected = selectedRoutes()
    const lines = samples.value.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
    const calls = selected.length * lines.length
    const text = instruction.value.trim()
    const demo = group.value === 'demo'
    const invalidLine = lines.findIndex(tooLong)
    const issue = paused ? '企业业务已暂停。'
      : !appIssues.has(app.value) || appIssues.get(app.value) ? '请选择已启用的正式发布应用。'
      : selected.length < 2 || selected.length > limits.candidates || new Set(selected).size !== selected.length
        ? '请选择 2 至 4 个不同的候选模型。'
      : selected.some(route => !route || routeIssue(route) || Boolean(route.demo) !== demo) ? '请选择同组且已授权的启用路由。'
      : tooLong(text) ? '评测指令最多 1000 字。'
      : !lines.length || lines.length > limits.samples ? '请输入 1 至 5 条非空用例。'
      : invalidLine !== -1 ? `第 ${invalidLine + 1} 条用例最多 1000 字。`
      : calls > limits.calls ? '单批最多 12 次模型调用，请减少候选或用例。' : ''
    return { selected, lines, calls, text, demo, issue }
  }

  function updateRun() {
    const { selected, lines, calls, demo, issue } = draft()
    readiness.textContent = `${selected.length} 个候选 × ${lines.length} 条用例，本批最多调用 ${calls} 次（上限 12 次）。` +
      (issue ? ` ${issue}` : '')
    confirmText.textContent = demo ? '我确认用例已脱敏，并同意运行此模拟评测。'
      : '我确认用例已脱敏，并同意发起真实模型调用，可能产生费用。'
    confirmation.disabled = !!issue || phase !== 'draft'
    run.disabled = confirmation.disabled || !confirmation.checked
  }

  function changed() {
    confirmation.checked = false
    runError.textContent = ''
    updateRun()
  }

  function showStage(title, ...children) {
    const heading = node('h2', '', title)
    heading.tabIndex = -1
    stage.replaceChildren(heading, ...children)
    runForm.hidden = true
    stage.hidden = false
    if (root.isConnected) heading.focus()
  }

  function backToDraft() {
    if (version !== state.version) return refreshHistory()
    phase = 'draft'
    batchId = undefined
    uncertainAction = undefined
    stage.replaceChildren()
    stage.hidden = true
    runForm.hidden = false
    updateChoices()
    if (!app.disabled) app.focus()
  }

  function showUnknown(action) {
    phase = 'unknown'
    uncertainAction = action
    const title = action === 'score' ? '评分提交结果待核对' : action === 'answers' ? '匿名回复已清除' : '运行结果待核对'
    showStage(title,
      node('p', '', action === 'answers' ? '离开页面后无法恢复匿名回复。可按原批次号刷新历史。'
        : '可刷新历史查找原批次。'),
      note(reconcileNotice),
      node('code', '', batchId), button('刷新并查找此批次', refreshHistory, 'compact', 'refresh'))
    search.value = batchId
    renderHistory(batchId)
  }

  function showFinished(batch) {
    phase = 'finished'
    showStage(batch.status === 'scored' ? '评分已揭晓' : '本批调用失败',
      batchInfo(batch), batch.status === 'failed' ? note(reconcileNotice) : undefined, comparison(batch),
      box('mev-actions', routeLink(), button('新建评测', backToDraft, 'compact')))
  }

  runForm.onsubmit = async event => {
    event.preventDefault()
    if (phase !== 'draft' || !root.isConnected) return
    const { selected, lines, text, issue } = draft()
    if (issue || !confirmation.checked) {
      runError.textContent = issue || '请先手动确认运行。'
      return
    }
    if (typeof globalThis.crypto?.randomUUID !== 'function') {
      runError.textContent = '当前页面无法生成批次号，请使用 HTTPS 或本机地址打开控制台。'
      return
    }
    const id = globalThis.crypto.randomUUID()
    batchId = id
    phase = 'running'
    const payload = { type: 'evaluate', version, id, app: app.value, providers: selected.map(route => route.id),
      instruction: text, samples: lines, confirm: true }
    instruction.value = samples.value = ''
    choices.replaceChildren()
    confirmation.checked = false
    run.disabled = true
    showStage('评测运行中', note('请留在本页等待匿名回复。'), node('code', '', id))
    let response
    try { response = await evaluate(payload) } catch {
      if (root.isConnected && phase === 'running') showUnknown('evaluate')
      return
    }
    if (!root.isConnected || phase !== 'running') return
    const batch = response?.batch
    if (batch?.id !== id || !['pending', 'failed'].includes(batch.status) ||
        !Number.isSafeInteger(response.version) || response.version < 1) {
      showUnknown('evaluate')
      return
    }
    version = response.version
    history.set(batch.id, batch)
    if (batch.status === 'failed') {
      showFinished(batch)
      renderHistory(batch.id)
      return
    }
    const grouped = groupAnswers(response.answers, lines.length, selected.length, batch.completed)
    if (grouped) {
      showScoring(lines, grouped)
      renderHistory()
    } else showUnknown('evaluate')
  }

  function showScoring(lines, grouped) {
    phase = 'blind'
    const ratings = []
    const remaining = node('p', 'mev-note')
    remaining.setAttribute('aria-live', 'polite')
    const submit = button('提交评分并揭晓', submitScores, 'primary')
    const questions = grouped.map((answers, sample) => {
      const cards = answers.map((answer, index) => {
        const label = `回答 ${String.fromCharCode(65 + index)}`
        const title = node('h4', '', label)
        if (typeof answer.text !== 'string') return node('article', 'mev-answer', title, note('调用失败，无法评分。'))
        const select = node('select', '', option('', '选择分数'), ...[1, 2, 3, 4, 5].map(score => option(String(score), `${score} 分`)))
        select.setAttribute('aria-label', `用例 ${sample + 1} ${label}评分`)
        select.onchange = updateRatings
        ratings.push({ key: answer.key, select })
        return node('article', 'mev-answer', title, node('p', 'mev-answer-text', answer.text), field('评分', select))
      })
      return node('section', 'mev-question', node('h3', '', `用例 ${sample + 1}`),
        node('p', 'mev-sample', lines[sample]), box('mev-answer-grid', ...cards))
    })
    function updateRatings() {
      const count = ratings.filter(rating => rating.select.value).length
      remaining.textContent = `已评分 ${count} / ${ratings.length} 项`
      submit.disabled = phase !== 'blind' || count !== ratings.length
    }

    async function submitScores() {
      if (phase !== 'blind' || !root.isConnected) return
      const scores = ratings.map(({ key, select }) => ({ key, score: Number(select.value) }))
      if (scores.some(({ score }) => !Number.isInteger(score) || score < 1 || score > 5)) return
      const id = batchId
      phase = 'scoring'
      showStage('正在提交评分', node('code', '', id))
      let response
      try { response = await evaluate({ type: 'score', version, id, scores }) } catch {
        if (root.isConnected && phase === 'scoring') showUnknown('score')
        return
      }
      if (!root.isConnected || phase !== 'scoring') return
      const batch = response?.batch
      if (batch?.id !== id || batch.status !== 'scored' || !Number.isSafeInteger(response.version) || response.version < 1) {
        showUnknown('score')
        return
      }
      version = response.version
      history.set(batch.id, batch)
      showFinished(batch)
      renderHistory()
    }

    showStage('匿名评分', note('每条用例独立随机排列。请为全部成功回答评 1 至 5 分，4 分及以上合格。提交一次后立即揭晓。'),
      ...questions, box('mev-actions', remaining, submit))
    updateRatings()
  }

  function batchInfo(batch) {
    return box('mev-batch-info', node('code', '', batch.id),
      note(`${batch.samples} 条用例 · ${batch.candidates} 个候选 · ${batch.completed} 次成功 · ${batch.failed} 次失败`))
  }

  function table(label, headings, rows) {
    const header = headings.map(text => {
      const cell = node('th', '', text)
      cell.scope = 'col'
      return cell
    })
    const scroll = box('mev-table', node('table', '', node('thead', '', node('tr', '', ...header)),
      node('tbody', '', ...rows.map(row => node('tr', '', ...row.map(value => node('td', '', value)))))))
    scroll.tabIndex = 0
    scroll.setAttribute('role', 'region')
    scroll.setAttribute('aria-label', label)
    return scroll
  }

  function comparison(batch) {
    if (!canReveal(batch) || !batch.results?.length) return note('暂无可查看的对比明细。')
    const rows = batch.results.map(result => [
      box('', node('strong', '', result.model), node('small', '', `${result.provider} · ${groupName(result.demo)}`)),
      `${result.success} / ${result.failed}`, metric(result.avgScore, '', '—'),
      Number.isFinite(result.passRate) ? percent.format(result.passRate) : '未知', metric(result.avgLatencyMs, ' ms'),
      metric(result.tokens), amount(result.estimate), amount(result.costPerPass),
    ])
    const details = batch.results.map(result => node('details', 'mev-details',
      node('summary', '', `查看 ${result.provider} 的请求明细`),
      table(`${result.provider} 的请求明细`, ['用例', '请求号', '评分', '失败原因'], result.rows.map(row => [
        String(row.sample), row.requestId ? node('code', '', row.requestId) : '—',
        metric(row.score, ' 分', '—'), row.code ?? '—',
      ]))))
    const revision = batch.revision == null ? '' : ` · 发布版本 ${batch.revision}`
    return box('mev-comparison',
      batch.status === 'scored' ? note(`应用 ID ${batch.app}${revision}`) : undefined,
      note('4 分及以上合格，合格率按全部用例计算，失败计不合格。费用按模型费率估算，不含人工。预算适配器逐笔向上取整到微元。'),
      table('模型评测对比', ['模型与路由', '成功 / 失败', '均分', '合格率', '平均耗时', 'Token', '估算费用', '单次合格成本'], rows),
      ...details)
  }

  function requestLookup(batch) {
    const requestIds = batch.requestIds ?? []
    return node('details', 'mev-details', node('summary', '', '核对预分配请求号'),
      node('p', 'mev-note', '应用 ID ', node('code', '', batch.app),
        ' · 发布版本 ', node('code', '', String(batch.revision ?? '未知')),
        ' · 节点 ID ', node('code', '', 'model-evaluation')),
      note('预分配不表示已发出或已扣费。请按原请求号核对预算流水与供应商账单，确认前请勿重发。'),
      requestIds.length ? node('ul', '', ...requestIds.map(id => node('li', '', node('code', '', id))))
        : note('此批次没有预分配请求号记录。'))
  }

  function renderHistory(openId) {
    const term = search.value.trim().toLowerCase()
    const rows = [...history.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limits.history)
      .filter(batch => batch.id.toLowerCase().includes(term))
    historyList.replaceChildren(...rows.map(batch => {
      const time = Date.parse(batch.at)
      const active = batch.id === batchId && activePhases.includes(phase)
      const details = node('details', 'mev-history-item',
        node('summary', '', box('mev-summary',
          node('strong', '', appLabel(batch.app)), node('span', 'badge ' + (statusClasses[batch.status] ?? ''), statuses[batch.status] ?? '未知'),
          node('small', '', Number.isFinite(time) ? date.format(time) : '时间未知'), node('code', '', batch.id))),
        box('mev-history-body', note(`发起人 ${batch.actor} · ${batch.samples} 条用例 · ${batch.candidates} 个候选 · ${batch.completed} 次成功 · ${batch.failed} 次失败`),
          batch.status === 'failed' ? note(reconcileNotice) : undefined,
          batch.status === 'pending' ? note('评分只能在发起评测的原页面完成。') : undefined,
          !active && canReveal(batch) ? comparison(batch) : undefined,
          !active && batch.status !== 'scored' ? requestLookup(batch) : undefined))
      details.open = batch.id === openId
      return details
    }))
    if (!rows.length) historyList.append(note(term ? '最近 20 批中未找到匹配的人工盲评。' : '暂无人工盲评记录。'))
  }

  function needsLeaveWarning() {
    return activePhases.includes(phase) ||
      (phase === 'draft' && !!(instruction.value || samples.value))
  }

  async function refreshHistory() {
    if (refreshing || (needsLeaveWarning() && !window.confirm(leaveNotice))) return
    const action = ({ running: 'evaluate', scoring: 'score', blind: 'answers', unknown: uncertainAction })[phase]
    const id = action ? batchId : undefined
    const lookup = { tenant: state.tenant, actor: state.actor, term: id ?? search.value.trim(), id, action }
    historyLookup = lookup
    refreshing = refreshButton.disabled = true
    try { await refresh() } catch { /* Keep the current list if the refresh fails. */ } finally {
      if (historyLookup === lookup) historyLookup = undefined
      refreshing = refreshButton.disabled = false
      if (root.isConnected) flash('未能更新历史，请查看顶部刷新状态。', true)
    }
  }

  app.onchange = updateGroups
  group.onchange = updateChoices
  instruction.oninput = samples.oninput = changed
  confirmation.onchange = updateRun
  search.oninput = () => renderHistory()
  updateGroups()
  const lookup = historyLookup
  if (lookup && lookup.tenant === state.tenant && lookup.actor === state.actor) {
    historyLookup = undefined
    search.value = lookup.term
    const found = history.get(lookup.id)
    if (lookup.id && (!found || found.status === 'running')) {
      batchId = lookup.id
      phase = 'unknown'
      uncertainAction = lookup.action
      showStage(found ? '原批次仍在运行' : '最近 20 批中未查到原批次',
        found ? batchInfo(found) : node('code', '', batchId), note(reconcileNotice))
    } else if (found && terminal(found)) showFinished(found)
    else if (found) {
      phase = 'finished'
      showStage('已查到原批次', batchInfo(found), note('历史状态为待评分。本页已无匿名回复，无法继续评分。'),
        note(reconcileNotice), button('新建评测', backToDraft, 'compact'))
    }
    renderHistory(lookup.id)
  } else renderHistory()

  const listeners = new AbortController()
  const guard = { capture: true, signal: listeners.signal }
  window.addEventListener('beforeunload', event => {
    if (!root.isConnected || !needsLeaveWarning()) return
    event.preventDefault()
    event.returnValue = true
  }, guard)
  window.addEventListener('hashchange', event => {
    if (!root.isConnected || !needsLeaveWarning() || window.confirm(leaveNotice)) return
    window.history.replaceState(null, '', event.oldURL)
    event.stopImmediatePropagation()
  }, guard)
  root.ownerDocument.addEventListener('click', event => {
    if (!root.isConnected || !event.target.closest?.('#refresh, #logout') || !needsLeaveWarning() || window.confirm(leaveNotice)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, guard)
  window.addEventListener('pagehide', () => {
    instruction.value = samples.value = ''
    if (phase === 'running') showUnknown('evaluate')
    else if (phase === 'scoring') showUnknown('score')
    else if (phase === 'blind') showUnknown('answers')
    else changed()
  }, guard)
  const observer = new MutationObserver(() => {
    if (root.isConnected) return
    observer.disconnect()
    listeners.abort()
  })
  queueMicrotask(() => {
    if (root.isConnected) observer.observe(root.ownerDocument, { childList: true, subtree: true })
    else listeners.abort()
  })
  return root
}

function groupAnswers(answers, samples, candidates, completed) {
  if (!Array.isArray(answers) || answers.length !== samples * candidates) return
  const grouped = Array.from({ length: samples }, () => [])
  const keys = new Set()
  let successes = 0
  for (const answer of answers) {
    if (typeof answer?.key !== 'string' || !answer.key || keys.has(answer.key) ||
        !Number.isInteger(answer.sample) || !grouped[answer.sample - 1]) return
    keys.add(answer.key)
    if (typeof answer.text === 'string') successes++
    grouped[answer.sample - 1].push(answer)
  }
  if (successes && successes === completed && grouped.every(rows => rows.length === candidates)) return grouped
}
