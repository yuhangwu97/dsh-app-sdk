import { documentEvidence } from './http-recognize.js'
import { compileDocuments, documentError, maxSources, readUpload, textSize } from './http-sources.js'
import { canChain, compileFlow, modelOutline, operationService, suggestFlow } from './http-planner.js'
import { discoverWrites } from './http-discovery.js'
import { actionChoice } from './http-action-choice.js'
import { inferAuth } from './http-auth.js'
import { askIntent, exampleGoal, exampleContinuation, exampleStages, targetWeight } from './http-intent.js'

const limit = 1024 * 1024
const labels = { tenant: '当前企业', user: '当前员工', idempotencyKey: '幂等键', runId: '运行编号' }
function identifier(name, vault) {
  const key = name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)
  const prefix = /^[a-z]/.test(key) && key !== 'demo' ? key : 'http_import'
  let id = prefix
  for (let i = 2; vault.some(r => r.id === id); i++) id = prefix + '_' + i
  return id
}

export function httpAssistRoutes(state) {
  const routes = []
  for (const app of state.studio.installed) {
    if (!app.published || !state.apps.some(a => a.id === app.id && a.enabled)) continue
    for (const route of state.models.providers) {
      if (!route.demo && !state.models.disabled?.includes(route.id) && (!route.apps || route.apps.includes(app.id)))
        routes.push({ app: app.id, provider: route.id, label: app.name + ' · ' + route.name + ' / ' + route.model })
    }
  }
  return routes
}

export function openHttpAssist({ state, writeApps, node, field, button, showDialog, designConnector, apply }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const line = (...children) => box('ha-line', ...children)
  const dialog = node('dialog', 'cx-designer ha')
  dialog.setAttribute('aria-label', '从文档生成连接器')
  const close = button('关闭', () => dialog.close(), 'compact')
  const message = node('div', 'cx-live-message')
  message.setAttribute('role', 'status')
  const source = Object.assign(node('textarea'), { rows: 5, spellcheck: false,
    placeholder: '粘贴 OpenAPI、Postman 集合，或逐行写明 HTTP 方法、路径和 JSON 响应示例。' })
  let sequence = 0, active = 0
  const blank = () => ({ name: '粘贴正文 ' + ++sequence, text: '' })
  let items = [blank()]
  const tabs = box('ha-sources')
  const issue = node('small', 'ha-error')
  issue.setAttribute('role', 'alert')
  const attachment = box('ha-notes')
  function suggestAttachment() {
    const item = items[active]
    attachment.hidden = true
    attachment.replaceChildren()
    if (!item.error || item.readError || item.reads?.length || !item.text.trim() ||
        !/^(?:返回|响应|输出|查询条件|查询参数|出参|response|output|query)/im.test(item.text) ||
        /(?:https?:\/\/|\b(?:GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\b|请求地址|请求方式|接口地址|请求方法|请求路径|接口路径|^\/)/im.test(item.text)) return
    const options = items.filter(s => s !== item).flatMap(s => (s.reads ?? []).map(url =>
      new Option(s.name + ' · GET ' + url, url)))
    if (!options.length) return
    const target = node('select', '', new Option('请选择已声明地址的 GET 接口', ''), ...options)
    const apply = button('补入接口标题', () => {
      if (!target.value) return
      source.value = 'GET ' + target.value + '\n' + source.value
      source.oninput()
      source.focus()
      source.setSelectionRange(0, source.value.indexOf('\n'))
      status('已在本份正文首行补入选定的 GET。请核对后点击「生成流程」。')
    }, 'compact')
    apply.disabled = true
    target.onchange = () => { apply.disabled = !target.value }
    attachment.hidden = false
    attachment.append(field('这份字段表属于哪个查询？', target, '仅补入另一份文档里的方法与地址，原文件保持不变。'), apply)
  }
  const file = Object.assign(node('input'), { type: 'file', multiple: true, accept: '.docx,.pdf,.json,.yaml,.yml,.md,.txt' })
  const url = Object.assign(node('textarea'), { rows: 2, spellcheck: false, placeholder: 'https://docs.example.org/api\n每行一个 HTTPS 地址' })
  const origins = state.connectorDocumentOrigins ?? []
  const fetchUrl = button('读取网址并生成', async () => {
    if (url.value.length > maxSources * 2050) return status('文档地址太长，请每行粘贴一个，最多 ' + maxSources + ' 行。', true)
    const values = url.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    if (!values.length) return status('请先粘贴文档地址。', true)
    const jobs = values.map((value, i) => {
      const parsed = URL.parse(value)
      const valid = value.length <= 2048 && origins.includes(parsed?.origin) && /^https:\/\/[^/\\@?#\s]+(?:\/[^\\?#\s]*)?$/.test(value)
      return { name: '网址 ' + (i + 1) + (valid ? ' · ' + parsed.host : ''), get: () => {
        if (!valid) throw Error('请粘贴正文，或移除此项后重新输入许可的 HTTPS 文档地址。地址最多 2048 字符，不能包含账号、参数或片段。')
        return designConnector({ method: 'httpDocument', url: value })
      } }
    })
    if (await read(jobs)) url.value = ''
  }, 'compact')
  fetchUrl.disabled = !origins.length
  const example = (label, ...names) => button(label, () => read(names.map(name => ({ name, get: async () => {
    const response = await fetch('/' + name, { credentials: 'omit', redirect: 'error' })
    if (!response.ok) throw Error('未能读取示例文档。')
    return { text: await response.text() }
  } })), true), 'compact')
  const multi = example('载入多文档示例', 'crm-api.md', 'benefits-api.md', 'tickets-api-brief.md')
  const bundle = example('载入跨系统写入示例', 'crm-api.md', 'benefits-api.md', 'tickets-api-brief.md',
    'ticket-writes.json', 'task-writes.json')
  const cross = example('载入跨系统示例', 'cross-system.md')
  const sample = example('载入三步工单示例', 'tickets-api.md')
  const add = button('追加正文', () => {
    items.push(blank())
    select(items.length - 1)
    source.focus()
  }, 'compact')
  const remove = button('移除此份', () => {
    items.splice(active, 1)
    if (!items.length) items.push(blank())
    select(Math.min(active, items.length - 1))
  }, 'compact')
  const base = node('select', '', new Option('使用文档声明', ''),
    ...(state.connectorHosts ?? []).filter(host => host.startsWith('https://')).map(host => new Option(host, host)))
  const discardAI = button('撤回本份 AI 结果', () => {
    items[active].ai = undefined
    items[active].count = undefined
    items[active].format = ''
    select(active)
  }, 'compact')
  const analyze = button('生成流程', () => read([]), 'primary')
  const routes = httpAssistRoutes(state)
  const recognize = node('details', 'ha-model', node('summary', '', 'AI 识别非标准文档 · 字段说明与响应层级'))
  const analyzeFields = button('预览识别范围', prepare, 'compact')
  const scope = box('')
  const route = node('select', '', ...routes.map((r, i) => new Option(r.label, String(i))))
  if (routes.length && !state.policy.paused) {
    recognize.append(field('授权应用与模型路由', route, '只分析 GET 文本片段，可能产生模型费用。'),
      analyzeFields, scope)
    route.onchange = () => scope.replaceChildren()
  } else recognize.append(hint('请为已发布应用启用正式模型路由。仍可直接生成本地流程。'))
  const upload = box('ha-source', field('上传 Word、PDF 或接口文档', file,
    '可多选，合计最多 ' + maxSources + ' 份。每份 .docx 或文字 PDF 上限 10 MiB，OpenAPI、Postman、Markdown 或文本上限 1 MiB。'),
    box('ha-url', field('或粘贴文档网址', url), fetchUrl),
    hint(origins.length ? '允许匿名读取，不跟随跳转 · ' + origins.join('、') : '未开放网址读取，可在首次配置中添加许可来源，或在下方粘贴正文。'),
    tabs, issue, attachment, field('接口正文 · 选择上方文档逐份修正', source),
    field('为本份文档补充缺失的服务地址', base),
    line(line(add, remove, discardAI), analyze), recognize,
    hint('载入示例将替换当前全部文档。'), line(bundle, multi, cross, sample))
  const preview = box('ha-preview')
  const goal = Object.assign(node('textarea'), { rows: 2, maxLength: 120, autocomplete: 'off',
    placeholder: '例如，逐条查询未关闭的工单，服务异常时跳过该条，提交升级审批' })
  goal.setAttribute('aria-label', '一句话业务需求')
  const compose = button('按需求编排', null, 'compact')
  goal.addEventListener('input', () => {
    if (/[\r\n]/.test(goal.value)) goal.value = goal.value.replace(/[\r\n]+/g, ' ')
  })
  const fill = (label, text) => button(label, () => {
    goal.value = text
    goal.oninput?.()
    goal.focus()
  }, 'compact')
  const purpose = box('ha-purpose', field('一句话业务需求（可选）', goal),
    line(hint('不要填写敏感信息。先本地分析，确认后才发送给模型。'),
      line(fill('填入示例需求', exampleGoal), fill('填入审批续跑示例', exampleContinuation),
        fill('填入多阶段示例', exampleStages), compose)))
  compose.hidden = true
  goal.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && !compose.hidden) {
      event.preventDefault()
      compose.click()
    }
  }
  const controls = node('fieldset', 'cx-live-controls', purpose, upload, preview)
  let busy = false
  function lock(value) { busy = controls.disabled = close.disabled = value }
  function status(text = '', error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }
  dialog.oncancel = event => { if (busy) event.preventDefault() }
  function prepare() {
    scope.replaceChildren()
    status()
    try {
      if (textSize(source.value) > limit) throw Error('正文最大 1 MiB，请保留需要分析的接口。')
      const { fragments, build } = documentEvidence(source.value)
      const consent = Object.assign(node('input'), { type: 'checkbox' })
      const run = button('请求 AI 识别', async () => {
        if (!consent.checked || busy) return
        const { app, provider } = routes[route.selectedIndex]
        const id = crypto.randomUUID()
        lock(true)
        status('正在识别字段 · ' + id)
        try {
          const result = await designConnector({ method: 'httpAssist', id, app, provider, confirm: true, fragments })
          if (result.requestId !== id) throw Error('INVALID_OUTPUT')
          const { doc, format, warnings } = build(result.proposal)
          items[active].ai = { doc, format, warnings }
          if (!await generate()) {
            status('已保留本份 AI 识别结果，请修正其余问题后重新生成。请求号 ' + id, true)
            return
          }
          status('已生成候选结构，请核对。请求号 ' + id +
            (result.usage ? ' · ' + result.usage.totalTokens + ' tokens' : ''))
        } catch (error) {
          status('未能生成可核验的字段结构，已保留正文。请核对模型授权与字段，再按请求号核查调用记录 ' + id, true)
        } finally { lock(false); scope.replaceChildren() }
      }, 'primary')
      run.disabled = true
      consent.onchange = () => { run.disabled = !consent.checked }
      scope.append(node('pre', '', JSON.stringify({ fragments }, null, 2)),
        node('label', 'ha-confirm', consent, '已核对并同意将以上路径、字段名和类型线索发送给所选模型'), run)
    } catch (error) { status(error.message, true) }
  }
  function sourceButtons(action, selected) {
    return items.map((item, index) => {
      const info = item.error ? '待修正' : item.ai ? 'AI 已识别' : Number.isInteger(item.count) ? item.count + ' 个接口' : ''
      const tab = button([index + 1 + '. ' + item.name, info].filter(Boolean).join(' · '), () => action(index), 'compact')
      tab.classList.toggle('ha-invalid', !!item.error)
      if (selected !== undefined) tab.setAttribute('aria-pressed', String(index === selected))
      tab.title = item.error || item.format || item.name
      return tab
    })
  }
  function refresh() {
    tabs.replaceChildren(...sourceButtons(select, active))
    add.disabled = items.length >= maxSources
    discardAI.hidden = !items[active].ai
    issue.textContent = items[active].error || ''
    suggestAttachment()
  }
  function select(index) {
    active = index
    source.value = items[index].text
    base.value = items[index].base ?? ''
    scope.replaceChildren()
    status()
    refresh()
  }
  select(0)
  source.oninput = () => {
    Object.assign(items[active], { text: source.value, error: '', readError: '', ai: undefined, count: undefined, format: '', reads: [] })
    scope.replaceChildren()
    status()
    refresh()
  }
  base.onchange = () => {
    const item = items[active]
    item.base = base.value
    item.reads = []
    item.error = item.readError
    scope.replaceChildren()
    status()
    refresh()
  }
  file.onchange = () => {
    const jobs = Array.from(file.files, f => ({ name: f.name, get: () => readUpload(f, designConnector) }))
    file.value = ''
    if (jobs.length) read(jobs)
  }
  async function read(jobs, replace = false) {
    if (busy) return false
    const keep = replace ? [] : jobs.length ? items.filter(d => d.text.trim() || d.readError) : items
    if (keep.length + jobs.length > maxSources) {
      status('合计最多 ' + maxSources + ' 份，本次未读取。请减少文件或移除已有文档。', true)
      return false
    }
    lock(true)
    scope.replaceChildren()
    try {
      const index = jobs.length ? keep.length : active
      items = keep
      for (const [i, job] of jobs.entries()) {
        status('正在读取 ' + (i + 1) + ' / ' + jobs.length + ' · ' + job.name)
        const item = { name: job.name, text: '' }
        items.push(item)
        try {
          const result = await job.get()
          if (typeof result.text !== 'string' || !result.text.trim()) throw Error('未读到正文，请在下方补充。')
          Object.assign(item, { text: result.text, kind: result.format, warnings: result.warnings })
        } catch (error) { item.readError = documentError(error) }
      }
      select(index)
      await generate()
      return true
    } finally { lock(false) }
  }
  async function generate() {
    status('正在核对文档与接口依赖…')
    try {
      render(await compileDocuments(items))
      status()
      upload.hidden = true
      compose.hidden = false
      dialog.scrollTop = 0
      return true
    } catch (error) {
      preview.replaceChildren()
      upload.hidden = false
      compose.hidden = true
      const i = items.findIndex(d => d.error)
      select(i < 0 ? active : i)
      if (source.value && routes.length && !items[active].ai) recognize.open = true
      status(documentError(error), true)
      return false
    }
  }

  function render({ provenance, format, operations, warnings }) {
    const discovered = discoverWrites({ operations, provenance, state })
    for (const row of discovered) {
      if (state.connectorVault?.some(v => v.id === row.id) || state.apps.some(a => a.id === row.app))
        row.issues.push('操作编号已存在。请修改文档中的 operationId，或移除此份写入文档后选择已有操作。')
    }
    const drafts = discovered.filter(row => !row.issues.length)
    const choices = [...writeApps.filter(a => !discovered.some(d => d.app === a.app)), ...drafts]
    const names = op => provenance.get(op).sources.map(s => (items.indexOf(s) + 1) + '. ' + s.name).join('、')
    const target = node('select')
    let manualTarget = false
    for (const [i, operation] of operations.entries()) {
      const { name, step } = operation
      target.add(new Option([step.method + ' ' + step.path, name, items.length > 1 ? names(operation) : ''].filter(Boolean).join(' · '), String(i)))
    }
    function chooseTarget() {
      if (manualTarget) return
      let best = 0
      const text = goal.value.trim()
      for (const [i, op] of operations.entries()) {
        if (op.step.method !== 'GET') continue
        const flow = operations.length <= 24 && (text || items.length > 1) ? suggestFlow(operations, i) : undefined
        const score = targetWeight(text, op, flow, operations)
        if (score >= best) {
          best = score
          target.selectedIndex = i
        }
      }
    }
    function edit(index) {
      preview.replaceChildren()
      upload.hidden = false
      compose.hidden = true
      select(index)
      source.focus()
    }
    const change = button('更换文档', () => edit(active), 'compact')
    const body = box('')
    const assist = box('')
    const use = button('在设计器中核对', null, 'primary')
    const mode = node('strong')
    const retry = routes.length && !state.policy.paused
      ? button('用 AI 核对字段', () => {
        edit(items.indexOf(provenance.get(operations[target.selectedIndex]).sources[0]))
        recognize.open = true
        prepare()
        recognize.scrollIntoView({ block: 'center' })
      }, 'compact') : null
    const receipts = new Set(discovered.filter(r => r.plan.receiptPath).map(r => r.baseURL + r.plan.receiptPath))
    const summary = line(node('strong', '', format + ' · ' + operations.length + ' 个可选操作' +
      (receipts.size ? ' · ' + receipts.size + ' 个回执查询' : '')), line(retry, change))
    const footer = box('ha-footer', hint('下一步可修改认证和每个步骤。此处不调用业务接口。'), use)
    const files = box('ha-sources', ...sourceButtons(edit))
    preview.replaceChildren(summary, files, hint('点击来源可更正正文或单独使用 AI 识别，然后重新生成。'),
      field('目标接口', target, '从目标向前查找依赖。可更换目标，或只保留最后一步。'),
      body, assist, footer)
    const hosts = state.connectorHosts ?? []
    const demo = hosts.includes('https://example.invalid')
    const fallback = demo ? 'https://example.invalid' : hosts.length === 1 ? hosts[0] : ''
    const vault = state.connectorVault ?? []
    function show(ops, index, proposal, origin) {
      let intent
      if (origin === 'AI 建议' && proposal && Object.hasOwn(proposal, 'intent')) {
        const { intent: suggested, ...graph } = proposal
        proposal = graph
        intent = suggested
      }
      const generated = compileFlow(ops, index, proposal)
      const plan = generated.plan
      const steps = [...(plan.steps ?? []), plan.request]
      const systems = {}
      const notes = [...new Set([...warnings, ...generated.warnings])]
      const used = new Set(proposal.order.flatMap(i => provenance.get(ops[i]).sources))
      for (const [i, item] of items.entries()) {
        if (!used.has(item) && !discovered.some(d => d.sources.includes(item.name))) notes.push((i + 1) + '. ' + item.name + ' 未参与当前流程，请核对目标、服务地址、认证和依赖字段。')
      }
      for (const [i, op] of generated.systems.entries()) {
        const key = i ? 'service' + (i + 1) : 'main'
        const url = operationService(op)
        const parsed = URL.parse(url)
        const label = (i ? '系统 ' + (i + 1) : '主系统') + (parsed ? ' · ' + parsed.host : '')
        const baseURL = url ? hosts.includes(parsed.origin) && (!demo || hosts.includes(url)) ? url : '' : fallback
        const auth = inferAuth(provenance.get(op).doc, steps.filter(s => (s.service ?? 'main') === key), baseURL, state.connectorIssuers)
        if (!url && items.length > 1) notes.push(names(op) + ' 未明确唯一的 HTTPS 地址，暂不能和其他文档串联。')
        if (url && !baseURL) notes.push(label + ' 未获准，请在设计器中指定实际服务地址。')
        notes.push(...auth.warnings.map(note => label + ' · ' + note))
        systems[key] = { baseURL, label, auth }
      }
      const { auth } = systems.main
      const cards = box('ha-steps')
      let identities = 0
      for (const [i, step] of steps.entries()) {
        const details = node('details')
        details.append(node('summary', '', step.params.length + ' 个参数 · ' + step.outputs.length + ' 个输出'))
        for (const p of step.params) {
          if (p.from === 'tenant' || p.from === 'user') identities++
          const from = p.from === 'previous' ? '第 ' + (p.sourceStep ?? i) + ' 步 · ' + p.value : labels[p.from] ?? '员工输入 · ' + p.value
          details.append(hint(p.in + '.' + p.name + (p.required ? ' *' : '') + ' ← ' + from))
        }
        details.append(hint('输出 · ' + (step.outputs.map(p => p.field).join('、') || '待补充')))
        const parents = new Set(step.params.filter(p => p.from === 'previous').map(p => p.sourceStep ?? i))
        const parallel = step.independent || (!i && steps.some(s => s.independent))
        const kind = step.list ? '列表' : [...parents].some(n => steps[n - 1].list) ? '逐条查询' : step.method === 'GET' ? '单条' : '写入审批'
        const label = parallel ? '并行 · ' + kind : parents.size > 1 ? '汇合 · ' + kind : kind
        cards.append(box('ha-step', node('strong', '', String(i + 1).padStart(2, '0')),
          box('', hint(systems[step.service ?? 'main'].label + ' · ' + systems[step.service ?? 'main'].auth.label),
            node('code', '', step.method + ' ' + step.path), hint('来源 · ' + names(ops[proposal.order[i]])), details), hint(label)))
      }
      const local = button('恢复本地推断', () => draw(), 'compact')
      const single = button('仅保留目标', () => {
        status()
        show(ops, index, { order: [index], bindings: [] }, '仅目标')
      }, 'compact')
      const notesPanel = node('details', 'ha-notes', node('summary', '', notes.length + ' 项需要核对'),
        ...notes.map(hint))
      notesPanel.open = notes.some(n => /缺少|补齐|没有|未找到|冲突|多个候选|跳过|未获准|未参与|未明确/.test(n))
      const dependencies = generated.links.map(link => hint(link))
      let candidate = plan
      const text = goal.value.trim()
      const questions = plan.request.method === 'GET' && (text || intent) ? askIntent({
        node, field, button, goal: text, plan, ordered: proposal.order.map(i => ops[i]), operations, intent, demo, writeApps: choices,
        onChange: value => {
          candidate = value
          use.disabled = !candidate
        },
      }) : null
      if (questions) candidate = null
      const selection = drafts.length && text && plan.request.method === 'GET' ? actionChoice({
        node, field, button, goal: text, apps: drafts, routes: state.policy.paused ? [] : routes, designConnector,
        onChoose(value) {
          if (value.length > goal.maxLength) return status('建议太长，请精简前置需求后再试。', true)
          goal.value = value
          goal.oninput()
          compose.click()
        },
      }) : null
      const actions = discovered.length ? box('ha-discovery',
        node('strong', '', '写入与补偿 · ' + drafts.length + ' / ' + discovered.length + ' 项可用'),
        hint('仅随流程保存选中的操作。查回接口复用写入认证，正式执行前须通过业务审批。'),
        ...discovered.map(row => {
          const undo = drafts.find(d => d.app === row.compensate)
          const detail = node('details', row.issues.length ? 'ha-warning' : '',
            node('summary', '', [row.name, row.method, row.issues.length ? '需补充' : '已匹配回执',
              undo && '失败时可' + undo.name].filter(Boolean).join(' · ')),
            node('code', '', row.baseURL + row.plan.request.path),
            hint('来源 · ' + row.sources.join('、') + ' · ' + row.auth.label),
            row.plan.receiptPath ? node('code', '', 'GET ' + row.plan.receiptPath) : null,
            ...row.issues.map(hint), ...row.warnings.map(hint))
          detail.open = !!row.issues.length
          return detail
        }), selection) : null
      mode.textContent = origin + ' · ' + generated.systems.length + ' 个系统 · ' + steps.length + ' 步'
      body.replaceChildren(line(mode, line(origin !== '本地推断' ? local : null, steps.length > 1 ? single : null)),
        actions, ...(questions ? [questions] : []),
        box('ha-info', node('strong', '', generated.systems.length > 1 ? '各系统独立认证' : auth.label), hint('身份绑定 ' + identities + ' 处 · 参数依赖 ' + proposal.bindings.length + ' 处')),
        cards, ...(dependencies.length ? [box('ha-links', ...dependencies)] : []),
        ...(notes.length ? [notesPanel] : []))
      const op = ops[index]
      const example = demo && systems.main.baseURL === 'https://crm.example.invalid' &&
        systems.service2?.baseURL === 'https://tickets.example.invalid' && plan.request.path.endsWith('/priority')
      const care = demo && plan.request.path.endsWith('/priority') && ['crm', 'benefits', 'tickets'].every(host =>
        Object.values(systems).some(s => s.baseURL === 'https://' + host + '.example.invalid'))
      const id = identifier(care ? 'customer_care' : example ? 'crm_tickets' : op.name || op.step.path.split('/').at(-1), vault)
      use.disabled = !candidate
      use.onclick = () => {
        if (busy || !candidate) return
        dialog.close()
        apply({ id, app: demo || drafts.length ? id : '', drafts: candidate.review?.after ? drafts : [], name: care ? '客户权益工单' : example ? '跨系统客户工单' : (op.name || id).slice(0, 60), plan: candidate, auth, systems })
      }
    }
    function draw() {
      status()
      const index = target.selectedIndex
      const current = provenance.get(operations[index]).sources[0]
      if (retry) retry.hidden = /(?:OpenAPI|Postman|AI 识别)/.test(current.format)
      assist.replaceChildren()
      use.disabled = true
      use.onclick = null
      let suggestion
      try {
        suggestion = suggestFlow(operations, index)
        show(operations, index, suggestion, '本地推断')
      } catch (error) {
        body.replaceChildren(hint(documentError(error)))
        return
      }
      if (operations[index].step.method !== 'GET') {
        assist.append(hint('此目标将生成独立写入草稿。要跨系统编排，请把目标改为提供业务数据的 GET，填写审批后的写入需求。'))
        return
      }
      const model = node('details', 'ha-model', node('summary', '', 'AI 辅助编排'))
      assist.append(model)
      if (!routes.length || state.policy.paused) {
        model.append(hint('需启用企业服务，为已发布应用配置可用的正式模型路由。当前可继续使用本地推断。'))
        return
      }
      const selected = operations[index]
      const candidates = [], systemIds = new Map()
      let skipped = 0
      const defaults = new Set(suggestion.order)
      const scope = node('details', 'ha-scope')
      const summary = node('summary')
      const options = box('ha-options')
      scope.append(summary, hint('勾选与目标相关的查询，最多 32 个、48 KiB。切换选择后请重新核对。'), options)
      for (const [i, op] of operations.entries()) {
        if (op.step.method !== 'GET' || !canChain(selected, op)) continue
        let item
        try { [item] = modelOutline([op]) }
        catch { skipped++; continue }
        const address = operationService(op)
        if (!systemIds.has(address)) systemIds.set(address, systemIds.size + 1)
        if (systemIds.get(address) > 32) { skipped++; continue }
        item.system = systemIds.get(address)
        const check = Object.assign(node('input'), { type: 'checkbox', disabled: i === index, checked: defaults.has(i) })
        options.append(node('label', 'ha-confirm', check, '系统 ' + item.system + ' · GET ' + item.path + ' · ' + names(op) + (i === index ? ' · 目标' : '')))
        candidates.push({ op, item, check })
      }
      if (!candidates.some(c => c.op === selected)) {
        model.append(hint('目标接口缺少业务输出或含敏感标识，无法发给模型。请继续本地配置。'))
        return
      }
      if (candidates.length <= 32 && textSize(JSON.stringify(candidates.map(c => c.item))) <= 48 * 1024)
        for (const { check } of candidates) check.checked = true
      let reads, position, outline
      const route = node('select', '', ...routes.map((r, i) => new Option(r.label, String(i))))
      const consent = Object.assign(node('input'), { type: 'checkbox' })
      const call = button('请求 AI 建议', propose, 'compact')
      const payload = node('pre')
      function reset() {
        consent.checked = false
        call.disabled = true
        const chosen = candidates.filter(c => c.check.checked)
        reads = chosen.map(c => c.op)
        position = reads.indexOf(selected)
        outline = chosen.map(c => c.item)
        summary.textContent = '分析范围 · ' + reads.length + ' / ' + candidates.length + ' 个候选查询' +
          (skipped ? '，已跳过 ' + skipped + ' 个不适合发送的接口' : '')
        const tooMany = reads.length > 32 || textSize(JSON.stringify(outline)) > 48 * 1024
        consent.disabled = tooMany
        if (tooMany) scope.open = true
        payload.textContent = tooMany ? '范围过大，请减少勾选的接口。' :
          JSON.stringify({ target: position, goal: goal.value.trim() || undefined, operations: outline }, null, 2)
        summary.classList.toggle('ha-excess', tooMany)
      }
      reset()
      options.onchange = route.onchange = reset
      consent.onchange = () => { call.disabled = !consent.checked }
      model.append(field('授权应用与模型路由', route, '使用该应用的模型调用权限，可能产生费用。'),
        hint('仅发送页面顶部的需求和下方勾选的接口结构。AI 建议将替换当前规则，请先核对发送内容。'),
        scope, node('details', '', node('summary', '', '查看发送给模型的数据'), payload),
        node('label', 'ha-confirm', consent, '同意发送上述接口结构与目标给所选模型'), call)
      async function propose() {
        if (consent.disabled || !consent.checked || busy) return
        const { app, provider } = routes[route.selectedIndex]
        const id = crypto.randomUUID()
        lock(true)
        status('正在分析接口依赖 · ' + id)
        try {
          const result = await designConnector({ method: 'httpAssist', app, provider, confirm: true, id,
            target: position, goal: goal.value.trim() || undefined, operations: outline })
          if (result.requestId !== id) throw Error('INVALID_OUTPUT')
          show(reads, position, result.proposal, 'AI 建议')
          status('已生成候选流程，仍需人工确认。请求号 ' + id +
            (result.usage ? ' · ' + result.usage.totalTokens + ' tokens' : ''))
          model.open = false
        } catch (error) {
          const reason = ({
            __proto__: null,
            INVALID_INPUT: '请精简接口、字段和目标，去除敏感内容。',
            INVALID_OUTPUT: '模型输出未通过结构核验。',
            DENIED: '请检查企业、应用和模型授权。',
            REVISION_CONFLICT: '版本已变化或请求已使用，请刷新后核对。',
            MODEL_LIMIT: '模型已达限额。', QUOTA_EXCEEDED: '请核对应用额度。',
          })[error.message] ?? '未获得可核实的编排建议。'
          status(reason + ' 已保留当前流程。重试前请核对调用记录 ' + id, true)
        } finally { reset(); lock(false) }
      }
    }
    target.onchange = () => { manualTarget = true; draw() }
    goal.oninput = () => {
      if (!upload.hidden) return
      use.disabled = true
      use.onclick = null
      assist.replaceChildren()
      body.replaceChildren(hint('业务需求已更改，请点「按需求编排」重新生成。'))
      status()
    }
    compose.onclick = () => { chooseTarget(); draw() }
    chooseTarget()
    draw()
  }
  dialog.append(box('sheet', box('cx-header', node('h2', '', '从文档生成连接器'), close),
    node('p', 'hint', '先生成可编辑草稿。请移除文档中的密钥和个人信息，只有确认后才会请求 AI。'), controls, message))
  showDialog(dialog)
}
