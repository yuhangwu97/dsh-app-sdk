const limits = { suites: 20, cases: 5, phrases: 5, routes: 4, calls: 12, history: 20 }
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false })
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 6 })
const statuses = { running: '运行中', scored: '已完成', failed: '失败', pending: '等待结果' }
const reasons = { mismatch: '与期望不一致', missing: '缺少必含短语', forbidden: '含有禁用短语' }
const reconcile = '请按原请求号核对预算流水与供应商账单。预分配请求号不代表已发出或已收费，核查前请勿重发。'
// Match the complete messages mapped by StudioPage and display only a fixed hint.
const evaluationAudit = '请按批次 ID 核对操作审计，确认前请勿重发。'
const evaluationHints = [
  '请核对评测样本、模型路由和评分字段。',
  '评测或应用配置已变更，请刷新后核对。',
  '请核对管理员权限、租户状态和模型路由授权。',
  '登录已失效，请重新登录。',
  '请核对评测容量和预算额度。',
  '评测服务尚未配置，请联系管理员。',
  '评测操作结果未确认。',
]
const formatTime = value => Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : '时间未知'
const metric = (value, unit = '') => Number.isFinite(value) ? number.format(value) + unit : '—'
const amount = value => !Number.isFinite(value) ? '—' : value > 0 && value < 0.000001 ? '< ¥0.000001' : currency.format(value)
const rate = value => Number.isFinite(value) ? percent.format(value) : '—'
const groupName = demo => demo ? '模拟' : '真实'

// Keep the pending lookup through studioPage refreshes, without retaining the draft.
let lastAttempt

function caseData(input, exact, include, exclude, index) {
  const fail = message => { throw Error(`用例 ${index + 1}${message}`) }
  if (!input || input.length > 1000) fail('的输入须为 1 至 1000 字符。')
  if (exact !== undefined) {
    if (!exact || exact.length > 500) fail('的完全匹配文本须为 1 至 500 字符。')
    return { input, include: [], exclude: [], exact }
  }
  if (!include.length && !exclude.length) fail('至少需要一条必含或禁用短语。')
  if ([...include, ...exclude].some(phrase => phrase.length > 100)) fail('的每条短语最多 100 字符。')
  if (include.some(required => exclude.some(forbidden => required.includes(forbidden))))
    fail('的必含短语中不能包含禁用短语。')
  return { input, include, exclude }
}

function suiteEditor({ node, button, field }, suite, suites) {
  const fields = node('div', 'reg-editor')
  const text = (value = '') => {
    const input = node('input', '')
    Object.assign(input, { type: 'text', value, autocomplete: 'off', spellcheck: false })
    return input
  }
  const textarea = (value = '', rows = 2) => {
    const input = node('textarea', '')
    Object.assign(input, { value, rows, autocomplete: 'off', spellcheck: false })
    return input
  }
  const id = text(suite?.id)
  id.readOnly = !!suite
  // A text input silently removes CR and LF before validation.
  const name = textarea(suite?.name, 1)
  name.style.resize = 'none'
  const cases = []
  const caseList = node('div', 'reg-stack')
  let caseEdited = false
  const addCase = button('添加用例', () => {
    caseEdited = true
    appendCase()
  }, 'compact')
  caseList.oninput = () => { caseEdited = true }

  function phrases(label, values) {
    const group = node('fieldset', 'reg-stack', node('legend', '', label))
    const list = node('div', 'reg-stack')
    const rows = []
    const add = button(`添加${label}`, () => {
      caseEdited = true
      append('')
    }, 'compact')
    group.append(list, node('div', 'reg-actions', add))

    function sync() {
      add.disabled = rows.length >= limits.phrases
      rows.forEach(({ input, remove }, index) => {
        input.setAttribute('aria-label', `${label} ${index + 1}`)
        remove.setAttribute('aria-label', `删除${label} ${index + 1}`)
      })
    }

    function append(value, focus = true) {
      if (rows.length >= limits.phrases) return
      const input = textarea(value, 1)
      input.placeholder = '最多 100 字符'
      const remove = button('删除', () => {
        const index = rows.indexOf(item)
        rows.splice(index, 1)
        row.remove()
        sync()
        caseEdited = true
        const next = rows[index]?.input ?? rows[index - 1]?.input ?? add
        next.focus()
      }, 'compact')
      const row = node('div', 'reg-phrase', input, remove)
      const item = { input, remove }
      rows.push(item)
      list.append(row)
      sync()
      if (focus) input.focus()
    }

    values.forEach(value => append(value, false))
    return { group, values: () => [...new Set(rows.map(({ input }) => input.value.trim()).filter(Boolean))] }
  }

  function syncCases() {
    addCase.disabled = cases.length >= limits.cases
    cases.forEach(({ legend, remove }, index) => {
      legend.textContent = `用例 ${index + 1}`
      remove.setAttribute('aria-label', `删除用例 ${index + 1}`)
    })
  }

  function appendCase(item = { input: '', include: [''], exclude: [] }, focus = true) {
    if (cases.length >= limits.cases) return
    const input = textarea(item.input)
    const exact = textarea(item.exact)
    const mode = node('select', '', node('option', '', '短语规则'), node('option', '', '完全匹配'))
    mode.selectedIndex = item.exact ? 1 : 0
    const include = phrases('必含短语', item.include)
    const exclude = phrases('禁用短语', item.exclude)
    const exactField = field('期望文本', exact, '最多 500 字符。去掉回答首尾空白后逐字比较。')
    const phraseFields = node('div', 'reg-rule-grid', include.group, exclude.group)
    function showRules() {
      exactField.hidden = mode.selectedIndex === 0
      phraseFields.hidden = !exactField.hidden
    }
    mode.onchange = showRules
    showRules()

    const legend = node('legend', '')
    const remove = button('删除用例', () => {
      const index = cases.indexOf(entry)
      cases.splice(index, 1)
      card.remove()
      syncCases()
      caseEdited = true
      const next = cases[index]?.input ?? cases[index - 1]?.input ?? addCase
      next.focus()
    }, 'compact')
    const card = node('fieldset', 'reg-case reg-stack', legend,
      field('用例输入', input, '脱敏文本，最多 1000 字符。'), field('匹配方式', mode), exactField, phraseFields,
      node('div', 'reg-actions', remove))
    const entry = {
      legend, remove, input,
      data: index => caseData(input.value.trim(), mode.selectedIndex === 1 ? exact.value.trim() : undefined,
        include.values(), exclude.values(), index),
    }
    cases.push(entry)
    caseList.append(card)
    syncCases()
    if (focus) input.focus()
  }

  const example = button('填入合成工单示例', () => {
    if ((id.value || name.value || caseEdited) &&
        !window.confirm('用合成示例替换当前名称和用例？')) return
    if (!suite && !id.value) {
      let sampleId = 'ticket-routing'
      for (let index = 2; suites.some(item => item.id === sampleId); index++) sampleId = `ticket-routing-${index}`
      id.value = sampleId
    }
    name.value = '工单分流示例'
    cases.length = 0
    caseList.replaceChildren()
    appendCase({ input: '合成工单：沙箱里多名测试员工无法登录，请判断负责团队。', include: ['身份'], exclude: ['财务'] }, false)
    appendCase({ input: '合成工单：同一笔模拟订单出现两笔扣款，请判断负责团队。', include: ['支付'], exclude: [] }, false)
    name.focus()
  }, 'compact')

  fields.append(node('p', 'reg-warning', suite
    ? '保存会覆盖当前用例正文。历史仅保留原评测集版本与结果摘要。请先移除个人信息、密钥和业务机密。'
    : '填写的输入和规则会持久化。请先移除个人信息、密钥和业务机密。'),
  node('div', 'reg-fields', field('评测集 ID', id, '1 至 64 个 ASCII 字母、数字、下划线或连字符。'), field('名称', name, '单行，最多 60 字符。')),
  node('p', 'reg-note', '每套 1 至 5 条用例。必含和禁用各最多 5 条，去掉首尾空白后去重。匹配区分大小写。'),
  node('div', 'reg-actions', example), caseList, node('div', 'reg-actions', addCase))
  if (suite) suite.cases.forEach(item => appendCase(item, false))
  else appendCase(undefined, false)

  return { fields, payload: () => {
    const suiteId = id.value.trim()
    const title = name.value.trim()
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(suiteId)) throw Error('请填写有效的评测集 ID。')
    if (!suite && suites.some(item => item.id === suiteId)) throw Error('评测集 ID 已存在，请换一个 ID。')
    if (!title || title.length > 60 || /[\r\n\v\f\u0085\u2028\u2029]/.test(name.value)) throw Error('请填写 1 至 60 字符的单行名称。')
    if (!cases.length) throw Error('请至少添加一条用例。')
    return { id: suiteId, name: title, cases: cases.map((item, index) => item.data(index)) }
  } }
}

export function regressions(ctx) {
  const { state, node, button, edit, field, table, evaluate, refresh } = ctx
  const root = node('section', 'reg-page')
  if (state.role !== 'admin') {
    root.hidden = true
    return root
  }

  const note = text => node('p', 'reg-note', text)
  const actions = (...children) => node('div', 'reg-actions', ...children)
  const option = (value, label) => {
    const item = node('option', '', label)
    item.value = value
    return item
  }
  function dataTable(label, headings, rows) {
    const result = table(headings, rows)
    if (!rows.length) return result
    result.classList.add('reg-table')
    result.setAttribute('role', 'region')
    result.setAttribute('aria-label', label)
    result.tabIndex = 0
    result.querySelectorAll('th').forEach(cell => { cell.scope = 'col' })
    return result
  }

  const suites = state.suites ?? []
  const prompts = state.prompts ?? []
  const apps = new Map((state.apps ?? []).map(app => [app.id, app]))
  const installed = (state.studio?.installed ?? []).filter(app => app.published && apps.get(app.id)?.enabled)
  const routes = [...new Map((state.models?.providers ?? []).map(route => [route.id, route])).values()]
  const disabled = new Set(state.models?.disabled ?? [])
  const paused = state.policy?.paused
  const mayEdit = !paused
  const appName = id => apps.get(id)?.name ?? id
  let version = state.version
  let history = (state.evaluations ?? []).slice(0, limits.history)
  let attempt = lastAttempt?.tenant === state.tenant && lastAttempt?.actor === state.actor ? lastAttempt : undefined
  let refreshing = false
  let latestBatch

  function saveSuite(suite) {
    if (!mayEdit || attempt?.running) return
    const editor = suiteEditor(ctx, suite, suites)
    edit(suite ? '编辑评测集' : '新建评测集', [editor.fields], () => ({
      type: 'suiteSave', version, ...editor.payload(), baseRevision: suite?.revision ?? null, confirm: true,
    }), suite ? '保存新版本' : '保存评测集')
  }

  function removeSuite(suite) {
    if (!mayEdit || attempt?.running) return
    edit('删除评测集', [node('p', 'reg-warning',
      `将删除「${suite.name}」版本 ${suite.revision} 的用例正文，历史评测摘要仍可查看。`)], () => ({
      type: 'suiteDelete', version, id: suite.id, baseRevision: suite.revision,
    }), '确认删除')
  }

  const app = node('select', '', option('', '选择正式发布应用'), ...installed.map(item =>
    option(item.id, `${appName(item.id)} · ${item.id} · 发布版 ${item.revision}`)))
  const prompt = node('select', '', option('', '选择 Prompt'), ...prompts.map(item => option(item.id, `${item.name} · ${item.id}`)))
  const promptRevision = node('select', '')
  const suite = node('select', '', option('', '选择评测集'), ...suites.map(item =>
    option(item.id, `${item.name} · 版本 ${item.revision} · ${item.cases.length} 条`)))
  if (suites.length === 1) suite.value = suites[0].id
  app.disabled = !installed.length
  prompt.disabled = !prompts.length
  suite.disabled = !suites.length
  const group = node('select', '')
  const choices = node('div', 'reg-choices')
  const routeNote = note('')
  const preview = node('details', 'reg-details')
  const confirmation = node('input', '')
  confirmation.type = 'checkbox'
  const consent = node('span', '')
  const readiness = note('')
  readiness.setAttribute('aria-live', 'polite')
  const budget = note('')
  const start = node('button', 'primary', '开始评测')
  start.type = 'submit'
  const runForm = node('form', 'panel reg-panel', node('h2', '', '发起回归评测'),
    node('div', 'reg-fields', field('应用', app), field('Prompt', prompt), field('Prompt 版本', promptRevision), field('评测集', suite)),
    prompts.length ? undefined : node('p', 'reg-note', '暂无 Prompt。',
      Object.assign(node('a', '', '前往 Prompt 管理中心创建 Prompt'), { href: '#prompts' })),
    node('div', 'reg-fields', field('路由分组', group)),
    node('fieldset', 'reg-stack', node('legend', '', '候选路由'), routeNote, choices), preview, readiness, budget,
    node('label', 'reg-choice reg-confirm', confirmation, consent), actions(start))
  runForm.autocomplete = 'off'

  const suiteButtons = []
  const create = button('新建评测集', () => saveSuite(), 'compact')
  const suiteRows = suites.map(item => {
    const modify = button('编辑', () => saveSuite(item), 'compact')
    const remove = button('删除', () => removeSuite(item), 'compact')
    modify.setAttribute('aria-label', `编辑 ${item.name}`)
    remove.setAttribute('aria-label', `删除 ${item.name}`)
    suiteButtons.push(modify, remove)
    return [node('div', '', node('strong', '', item.name), node('small', '', item.id)),
      String(item.revision), String(item.cases.length), formatTime(item.at), actions(modify, remove)]
  })
  const attemptPanel = node('section', 'panel reg-panel')
  attemptPanel.hidden = true
  const search = node('input', '')
  Object.assign(search, { type: 'search', autocomplete: 'off', placeholder: '批次号或请求号' })
  const refreshButton = button('刷新历史', refreshHistory, 'compact')
  const historyList = node('div', 'reg-stack')
  root.append(runForm, attemptPanel,
    node('section', 'panel reg-panel', actions(node('h2', '', `评测集（${suites.length} / ${limits.suites}）`), create),
      note('仅保存每套用例的最新正文。请只保存已脱敏或合成的数据。'),
      suiteRows.length ? dataTable('评测集', ['名称', '版本', '用例', '更新时间', '操作'], suiteRows) : note('暂无评测集，可用合成工单示例快速新建。')),
    node('section', 'panel reg-panel', actions(node('h2', '', '历史与趋势'), refreshButton),
      note('回归评测与盲评共用最近 20 批摘要。历史不保存旧用例正文或模型回答。'),
      note('按同应用、同评测集及版本、同路由和模型 ID、同模拟或真实分组对比。调用失败计入合格率分母。'),
      field('查找历史', search), historyList))

  function authorized(route) {
    return app.value && !disabled.has(route.id) && (!route.apps || route.apps.includes(app.value))
  }

  function updateRoutes() {
    const authorizedRoutes = routes.filter(authorized)
    const simulated = authorizedRoutes.filter(route => route.demo).length
    const live = authorizedRoutes.length - simulated
    const selected = group.value
    group.replaceChildren(option('real', `真实（${live} 条可选）`), option('demo', `模拟（${simulated} 条可选）`))
    group.value = (selected === 'real' && live) || (selected === 'demo' && simulated) ? selected : live ? 'real' : 'demo'
    group.disabled = !authorizedRoutes.length
    renderChoices()
  }

  function renderChoices() {
    const available = routes.filter(route => authorized(route) && Boolean(route.demo) === (group.value === 'demo'))
    routeNote.textContent = !app.value ? '选择应用后显示已启用且授权的路由。'
      : available.length ? '同组选择 1 至 4 条，单批最多调用 12 次。' : '此应用在所选分组没有可用路由。'
    choices.replaceChildren(...available.map(route => {
      const input = node('input', '')
      Object.assign(input, { type: 'checkbox', value: route.id })
      input.onchange = changed
      return node('label', 'reg-choice', input, node('span', '', node('strong', '', route.name ?? route.id),
        node('small', '', `${route.model} · ${route.id}`)))
    }))
    changed()
  }

  function updatePrompt() {
    const versions = [...(prompts.find(item => item.id === prompt.value)?.versions ?? [])].sort((a, b) => b.revision - a.revision)
    promptRevision.replaceChildren(...(versions.length ? versions.map(item => option(String(item.revision), `版本 ${item.revision}`))
      : [option('', '暂无可选版本')]))
    promptRevision.disabled = !versions.length
    renderPreview()
    changed()
  }

  function selection() {
    const set = suites.find(item => item.id === suite.value)
    const instruction = prompts.find(item => item.id === prompt.value)?.versions.find(item => String(item.revision) === promptRevision.value)
    const providers = Array.from(choices.querySelectorAll('input:checked'), input => input.value)
    return { set, instruction, providers, calls: providers.length * (set?.cases.length ?? 0) }
  }

  function renderPreview() {
    const { set, instruction } = selection()
    const cases = set?.cases.map((item, index) => {
      const rules = item.exact ? node('p', 'reg-text', node('strong', '', '完全匹配'), `\n${item.exact}`)
        : node('div', 'reg-rule-grid', ...[['必含短语', item.include], ['禁用短语', item.exclude]].map(([label, phrases]) => {
          const value = phrases.length ? node('ul', 'reg-text', ...phrases.map(phrase => node('li', '', phrase))) : note('无')
          return node('div', '', node('strong', '', label), value)
        }))
      return node('section', 'reg-case reg-stack', node('h3', '', `用例 ${index + 1}`), node('p', 'reg-text', item.input), rules)
    })
    preview.replaceChildren(node('summary', '', set ? `预览指令与 ${set.cases.length} 条用例` : '预览指令与用例'),
      node('div', 'reg-stack reg-detail-body', node('h3', '', 'Prompt 指令'),
        instruction ? node('p', 'reg-text', instruction.instruction) : note('请选择 Prompt 和版本。'),
        ...(cases ?? [note('请选择评测集。')])))
  }

  function updateRun() {
    const { set, instruction, providers, calls } = selection()
    const issue = paused ? '企业业务已暂停。' : !installed.length ? '暂无已启用的正式发布应用。' : !app.value ? '请选择应用。'
      : !instruction ? '请选择 Prompt 和版本。' : !set ? '请选择评测集。'
        : !providers.length || providers.length > limits.routes ? '请选择 1 至 4 条候选路由。'
          : calls > limits.calls ? '请减少候选或用例，单批上限为 12 次。' : ''
    readiness.textContent = `${providers.length} 条路由 × ${set?.cases.length ?? 0} 条用例，最多 ${calls} 次调用。${issue}`
    const demo = group.value === 'demo'
    budget.hidden = demo
    if (!demo) budget.textContent = '请前往「模型与成本」核对模型账期和授权。本批实际费用取决于模型费率与用量，以账单为准。'
    consent.textContent = demo ? '我确认用例已脱敏，并同意执行本批模拟评测。'
      : '我确认用例已脱敏，并同意本批真实模型调用可能占用预算并产生费用，调用失败也需核对账单。'
    confirmation.disabled = !!issue || !!attempt || refreshing
    start.disabled = confirmation.disabled || !confirmation.checked
    create.disabled = !mayEdit || !!attempt?.running || suites.length >= limits.suites
    suiteButtons.forEach(control => { control.disabled = !mayEdit || !!attempt?.running })
    refreshButton.disabled = refreshing || !!attempt?.running
  }

  function changed() {
    confirmation.checked = false
    updateRun()
  }

  function renderAttempt() {
    attemptPanel.hidden = !attempt && !latestBatch
    if (!attempt) {
      if (!latestBatch) return
      const { id, status, completed, failed } = latestBatch
      const result = node('p', '', `${completed} 次调用成功，${failed} 次调用失败。`)
      result.setAttribute('role', 'status')
      const show = button('查看本批结果', () => {
        renderHistory(id)?.focus()
      }, 'compact')
      attemptPanel.replaceChildren(node('h2', '', status === 'scored' ? '本批评测已完成' : '本批调用全部失败'),
        result, actions(show, node('code', '', id)))
      return
    }
    const found = history.find(batch => batch.id === attempt.id && batch.regression)
    const title = attempt.running ? '正在发起回归评测' : found?.status === 'running' ? '原批次仍在运行' : '需核查原批次'
    const status = node('p', '', attempt.running ? '正在等待本批结果。' : '暂未取得完整结果，请刷新历史或查操作审计。')
    status.setAttribute('role', 'status')
    const controls = attempt.running ? undefined : actions(button('刷新并查找原批次', refreshHistory, 'compact'),
      found?.status === 'running' ? undefined : button('已核查，允许发起新批次', () => {
        if (!window.confirm('确认已核对原批次的请求与费用，允许发起独立的新批次？')) return
        if (lastAttempt === attempt) lastAttempt = undefined
        attempt = undefined
        renderAttempt()
        changed()
      }, 'compact'))
    attemptPanel.replaceChildren(node('h2', '', title), node('code', '', attempt.id), status,
      ...(attempt.hint ? [note(attempt.hint)] : []),
      ...(attempt.running ? [] : [note('如未查到批次，请按批次号查操作审计，再按已分配的请求号核对。历史过期后不再展示原明细。'),
        note(reconcile)]), ...(controls ? [controls] : []))
  }

  function follow(record) {
    record.outcome.then(response => {
      if (!root.isConnected || attempt !== record) return
      if (response) {
        const { batch } = response
        if (response.version >= version) history = [batch, ...history.filter(item => item.id !== batch.id)].slice(0, limits.history)
        version = Math.max(version, response.version)
        if (batch.results?.length) {
          latestBatch = batch
          attempt = undefined
        }
      }
      renderAttempt()
      renderHistory(record.id)
      changed()
    })
  }

  runForm.onsubmit = event => {
    event.preventDefault()
    if (start.disabled || attempt || !root.isConnected) return
    const { set, instruction, providers } = selection()
    const id = globalThis.crypto?.randomUUID?.()
    if (!id) {
      ctx.flash('当前页面无法生成安全的批次号，请通过 HTTPS 或本机控制台访问。', true)
      return
    }
    const payload = { type: 'regress', id, version, app: app.value, suite: set.id, suiteRevision: set.revision,
      prompt: prompt.value, promptRevision: instruction.revision, providers, confirm: true }
    const record = { id, tenant: state.tenant, actor: state.actor, running: true }
    attempt = lastAttempt = record
    latestBatch = undefined
    changed()
    renderAttempt()
    record.outcome = (async () => {
      try {
        const response = await evaluate(payload)
        const batch = response?.batch
        if (!Number.isSafeInteger(response?.version) || response.version < payload.version || batch?.id !== id ||
            !batch.regression || !['scored', 'failed'].includes(batch.status)) return
        if (batch.results?.length && lastAttempt === record) lastAttempt = undefined
        return response
      } catch (error) {
        // The request may have reached the service. Keep its ID for reconciliation.
        const message = error?.message
        record.hint = evaluationHints.find(hint => message === hint + evaluationAudit)
      } finally {
        record.running = false
      }
    })()
    follow(record)
  }

  function batchVersions(batch) {
    const meta = batch.regression
    return `${appName(batch.app)}（${batch.app}）发布版 ${batch.revision} · ${meta.suiteName}（${meta.suite}）版本 ${meta.suiteRevision} · Prompt ${meta.prompt} 版本 ${meta.promptRevision}`
  }

  function previousResults(batch, result) {
    return history.slice(history.findIndex(item => item.id === batch.id) + 1).flatMap(candidate => {
      if (candidate.app !== batch.app || candidate.regression?.suite !== batch.regression.suite ||
          candidate.regression.suiteRevision !== batch.regression.suiteRevision) return []
      const old = candidate.results?.find(item => item.provider === result.provider && item.model === result.model && item.demo === result.demo)
      return old ? [{ batch: candidate, result: old }] : []
    })
  }

  function rowStatus(row) {
    if (!row) return '—'
    if (row.score === 5) return '合格'
    if (row.score === 1) return `未合格 · ${Object.hasOwn(reasons, row.reason) ? reasons[row.reason] : '规则未通过'}`
    return row.code ? `调用失败 · ${row.code}` : '结果未知'
  }

  function comparison(batch) {
    const entries = batch.results.map(result => ({ result, previous: previousResults(batch, result) }))
    const summary = entries.map(({ result, previous }) => {
      const last = previous[0]?.result
      const difference = last && Number.isFinite(last.passRate) && Number.isFinite(result.passRate)
        ? (result.passRate - last.passRate) * 100 : null
      const delta = difference === null ? '暂无同组基线' : difference === 0 ? '持平'
        : `${difference > 0 ? '+' : '−'}${number.format(Math.abs(difference))} 个百分点`
      return [node('div', '', node('strong', '', result.model), node('small', '', `${result.provider} · ${groupName(result.demo)}`)),
        `${result.rows.filter(row => row.score === 5).length} / ${batch.samples} · ${rate(result.passRate)}`, delta,
        `${result.success} / ${result.failed}`, metric(result.avgScore), metric(result.avgLatencyMs, ' ms'),
        metric(result.tokens), amount(result.estimate), amount(result.costPerPass)]
    })
    return node('div', 'reg-stack', dataTable('候选模型结果',
      ['模型与路由', '合格数 / 用例数', '较上次合格率', '调用成功 / 失败', '均分', '平均耗时', 'Token', '估算费用', '单次合格成本'], summary),
    ...entries.map(({ result, previous }) => {
      const last = previous[0]
      const rows = result.rows.map(row => {
        const old = last?.result.rows.find(item => item.sample === row.sample)
        const difference = old && (row.score !== old.score || row.reason !== old.reason || row.code !== old.code)
        return [`用例 ${row.sample}`, rowStatus(row), row.requestId ? node('code', '', row.requestId) : '—',
          rowStatus(old), old ? difference ? '有变化' : '持平' : '暂无基线']
      })
      const trend = [{ batch, result }, ...previous].map(item => [
        formatTime(item.batch.at), node('code', '', item.batch.id), `发布版 ${item.batch.revision}`,
        `${item.batch.regression.prompt} · 版本 ${item.batch.regression.promptRevision}`, rate(item.result.passRate),
      ])
      return node('details', 'reg-details', node('summary', '', `${result.model} · ${result.provider} · ${groupName(result.demo)} · 用例与趋势`),
        node('div', 'reg-stack reg-detail-body', last ? note(`上次可比批次 ${last.batch.id} · ${batchVersions(last.batch)}`) : undefined,
          dataTable('用例结果与上次差异', ['用例', '本次结果', '请求号', '上次结果', '变化'], rows),
          dataTable('同组历史合格率', ['时间', '批次号', '应用发布版本', 'Prompt 版本', '合格率'], trend)))
    }))
  }

  function requestLookup(batch) {
    return node('details', 'reg-details', node('summary', '', '核对原请求号'),
      node('div', 'reg-stack reg-detail-body', note(reconcile),
        batch.requestIds?.length ? node('ul', 'reg-requests', ...batch.requestIds.map(id => node('li', '', node('code', '', id))))
          : note('此批次没有可用的请求号，请先按批次号查操作审计。')))
  }

  function renderHistory(openId) {
    const term = search.value.trim().toLowerCase()
    const rows = history.filter(batch => batch.regression).filter(batch => batch.id === openId || !term ||
      batch.id.toLowerCase().includes(term) || batch.requestIds?.some(id => id.toLowerCase().includes(term)))
    let openedSummary
    historyList.replaceChildren(...rows.map(batch => {
      const summary = node('summary', '', node('span', 'reg-history-label', node('strong', '', batchVersions(batch)),
        node('small', '', `${statuses[batch.status] ?? '未知'} · ${formatTime(batch.at)}`), node('code', '', batch.id)))
      const details = node('details', 'reg-details', summary,
        node('div', 'reg-stack reg-detail-body', note(`${batch.candidates} 条路由 · ${batch.samples} 条用例 · ${batch.completed} 次调用成功 · ${batch.failed} 次调用失败`),
          batch.results?.length ? comparison(batch) : note('暂无用例结果，可能仍在运行、中断或已过期。'),
          batch.status === 'scored' && batch.results?.length && batch.failed === 0 ? undefined : requestLookup(batch)))
      details.open = batch.id === openId
      if (details.open) openedSummary = summary
      return details
    }))
    if (!rows.length) historyList.append(note(term ? '最近 20 批中未找到匹配记录。请按原批次号或请求号核查，确认前请勿重发。' : '暂无回归评测记录。'))
    return openedSummary
  }

  async function refreshHistory() {
    if (refreshing || attempt?.running) return
    refreshing = true
    changed()
    try {
      await refresh()
    } catch {
      if (root.isConnected) ctx.flash('未能刷新历史，请检查连接。', true)
    } finally {
      if (root.isConnected) {
        refreshing = false
        changed()
      }
    }
  }

  app.onchange = updateRoutes
  group.onchange = renderChoices
  prompt.onchange = updatePrompt
  suite.onchange = promptRevision.onchange = () => { renderPreview(); changed() }
  confirmation.onchange = updateRun
  search.oninput = () => renderHistory()
  if (attempt && history.find(batch => batch.id === attempt.id && batch.regression)?.results?.length) {
    if (lastAttempt === attempt) lastAttempt = undefined
    latestBatch = history.find(batch => batch.id === attempt.id)
    attempt = undefined
    renderHistory(latestBatch.id)
  } else {
    renderHistory(attempt?.id)
    if (attempt) follow(attempt)
  }
  renderAttempt()
  const target = ctx.regressionTarget
  if (target) {
    if (!installed.some(item => item.id === target.app)) {
      ctx.flash('所选应用当前不可用于评测，请重新选择应用。', true)
    } else if (!prompts.some(item => item.id === target.prompt)) {
      ctx.flash('所选 Prompt 当前不可用，请重新选择。', true)
    } else {
      app.value = target.app
      prompt.value = target.prompt
    }
  }
  updateRoutes()
  updatePrompt()
  if (target && prompt.value) {
    promptRevision.value = String(target.promptRevision)
    renderPreview()
    changed()
    if (!promptRevision.value) ctx.flash('所选 Prompt 版本已不可用，请重新选择版本。', true)
  }
  return root
}
