import { normalizeDocument } from './http-document.js'
import { analyzeDocument, compileFlow, modelOutline, sameService, suggestFlow } from './http-planner.js'
import { inferAuth } from './http-auth.js'

const limit = 1024 * 1024
const labels = { tenant: '当前企业', user: '当前员工', idempotencyKey: '幂等键', runId: '运行编号' }
const textSize = source => new TextEncoder().encode(source).length
function identifier(name, vault) {
  const key = name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)
  const prefix = /^[a-z]/.test(key) && key !== 'demo' ? key : 'http_import'
  let id = prefix
  for (let i = 2; vault.some(r => r.id === id); i++) id = prefix + '_' + i
  return id
}

async function parseDocument(text) {
  if (textSize(text) > limit) throw Error('最大支持 1 MiB，请保留相关接口和必要的响应结构。')
  const yaml = !/^\s*[{[]/.test(text) && /^["']?openapi["']?\s*:/im.test(text)
  if (yaml) {
    const parser = await import('./http-yaml.js').catch(() => { throw Error('无法加载 YAML 解析器，请改用 OpenAPI JSON。') })
    text = parser.openApiYaml(text)
  }
  const { doc, format, warnings } = normalizeDocument(text)
  const catalog = analyzeDocument(doc)
  return { doc, format: format + (yaml ? ' YAML' : ''), operations: catalog.operations, warnings: [...warnings, ...catalog.warnings] }
}

export function openHttpAssist({ state, node, field, button, showDialog, designConnector, apply }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const line = (...children) => box('ha-line', ...children)
  const dialog = node('dialog', 'cx-designer ha')
  dialog.setAttribute('aria-label', '从文档生成连接器')
  const close = button('关闭', () => dialog.close(), 'compact')
  const message = node('div', 'cx-live-message')
  message.setAttribute('role', 'status')
  const source = Object.assign(node('textarea'), { rows: 9, spellcheck: false, maxLength: limit,
    placeholder: '粘贴 OpenAPI、Postman 集合，或逐行写明 HTTP 方法、路径和 JSON 响应示例。' })
  const file = Object.assign(node('input'), { type: 'file', accept: '.json,.yaml,.yml,.md,.txt' })
  const sample = button('载入三步工单示例', async () => {
    await read(async () => {
      const response = await fetch('/tickets-api.md', { credentials: 'omit', redirect: 'error' })
      if (!response.ok) throw Error()
      file.value = ''
      return response.text()
    })
  }, 'compact')
  const analyze = button('生成流程', () => read(() => source.value), 'primary')
  const upload = box('ha-source', field('选择接口文档', file, 'OpenAPI 3 JSON / YAML、Postman v2.1、Markdown 或文本，最大 1 MiB。'),
    field('或粘贴接口文档', source), line(sample, analyze))
  const preview = box('ha-preview')
  const controls = node('fieldset', 'cx-live-controls', upload, preview)
  let busy = false
  function lock(value) { busy = controls.disabled = close.disabled = value }
  function status(text = '', error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }
  dialog.oncancel = event => { if (busy) event.preventDefault() }
  source.oninput = () => { file.value = ''; status() }
  file.onchange = () => {
    const selected = file.files[0]
    if (!selected || busy) return
    if (selected.size > limit) { status('文件超过 1 MiB，请精简。', true); return }
    read(() => selected.text())
  }
  async function read(get) {
    if (busy) return
    lock(true)
    status('正在本地识别接口…')
    try {
      let text
      try { text = await get() }
      catch { throw Error('文件读取失败，请重新选择或直接粘贴。') }
      source.value = text
      const result = await parseDocument(text)
      status()
      render(result)
      upload.hidden = true
      dialog.scrollTop = 0
    } catch (error) {
      preview.replaceChildren()
      status(error.message || '未能识别文档，请检查接口定义和 JSON 样例。', true)
    } finally { lock(false) }
  }

  function render({ doc, format, operations, warnings }) {
    const target = node('select')
    for (const [i, { name, step }] of operations.entries())
      target.add(new Option([step.method + ' ' + step.path, name].filter(Boolean).join(' · '), String(i)))
    const lastRead = operations.findLastIndex(o => o.step.method === 'GET')
    target.selectedIndex = Math.max(0, lastRead)
    const change = button('更换文档', () => {
      status()
      preview.replaceChildren()
      upload.hidden = false
      source.focus()
    }, 'compact')
    const body = box('')
    const assist = box('')
    const use = button('在设计器中核对', null, 'primary')
    const mode = node('strong')
    const summary = line(node('strong', '', format + ' · 识别到 ' + operations.length + ' 个接口'), change)
    const footer = box('ha-footer', hint('下一步可修改认证和每个步骤。此处不调用业务接口。'), use)
    preview.replaceChildren(summary, field('目标接口', target, '从目标向前查找依赖。可更换目标，或只保留最后一步。'),
      body, assist, footer)
    const hosts = state.connectorHosts ?? []
    const demo = hosts.includes('https://example.invalid')
    const baseURL = demo ? 'https://example.invalid' : hosts.length === 1 ? hosts[0] : ''
    const vault = state.connectorVault ?? []
    function show(ops, index, proposal, origin) {
      const generated = compileFlow(ops, index, proposal)
      const plan = generated.plan
      const steps = [...(plan.steps ?? []), plan.request]
      const auth = inferAuth(doc, steps, baseURL, state.connectorIssuers)
      const notes = [...new Set([...warnings, ...generated.warnings, ...auth.warnings])]
      const cards = box('ha-steps')
      let identities = 0
      for (const [i, step] of steps.entries()) {
        const details = node('details')
        details.append(node('summary', '', step.params.length + ' 个参数 · ' + step.outputs.length + ' 个输出'))
        for (const p of step.params) {
          if (p.from === 'tenant' || p.from === 'user') identities++
          const from = p.from === 'previous' ? '上一步 · ' + p.value : labels[p.from] ?? '员工输入 · ' + p.value
          details.append(hint(p.in + '.' + p.name + (p.required ? ' *' : '') + ' ← ' + from))
        }
        details.append(hint('输出 · ' + (step.outputs.map(p => p.field).join('、') || '待补充')))
        const label = step.list ? '列表' : steps[i - 1]?.list ? '逐条查询' : step.method === 'GET' ? '单条' : '写入审批'
        cards.append(box('ha-step', node('strong', '', String(i + 1).padStart(2, '0')),
          box('', node('code', '', step.method + ' ' + step.path), details), hint(label)))
      }
      const local = button('恢复本地推断', () => draw(), 'compact')
      const single = button('仅保留目标', () => {
        status()
        show(ops, index, { order: [index], bindings: [] }, '仅目标')
      }, 'compact')
      mode.textContent = origin + ' · ' + steps.length + ' 步'
      const notesPanel = node('details', 'ha-notes', node('summary', '', notes.length + ' 项需要核对'),
        ...notes.slice(0, 16).map(hint), notes.length > 16 ? hint('其余提示请精简文档后查看。') : null)
      const dependencies = generated.links.map(link => hint(link))
      body.replaceChildren(line(mode, line(origin !== '本地推断' ? local : null, steps.length > 1 ? single : null)),
        box('ha-info', node('strong', '', auth.label), hint('身份绑定 ' + identities + ' 处 · 参数依赖 ' + proposal.bindings.length + ' 处')),
        cards, ...(dependencies.length ? [box('ha-links', ...dependencies)] : []),
        ...(notes.length ? [notesPanel] : []))
      const op = ops[index]
      const id = identifier(op.name || op.step.path.split('/').at(-1), vault)
      use.onclick = () => {
        if (busy) return
        dialog.close()
        apply({ id, app: demo ? id : '', name: (op.name || id).slice(0, 60), plan, auth })
      }
    }
    function draw() {
      status()
      const index = target.selectedIndex
      show(operations, index, suggestFlow(operations, index), '本地推断')
      assist.replaceChildren()
      if (operations[index].step.method !== 'GET') {
        assist.append(hint('写操作只生成独立草稿，需复核幂等键和回执。员工提交后由管理员逐笔审批。'))
        return
      }
      const model = node('details', 'ha-model', node('summary', '', 'AI 辅助编排'))
      assist.append(model)
      const routes = []
      for (const app of state.studio.installed) {
        if (!app.published || !state.apps.some(a => a.id === app.id && a.enabled)) continue
        for (const route of state.models.providers) {
          if (!route.demo && !state.models.disabled?.includes(route.id) && (!route.apps || route.apps.includes(app.id)))
            routes.push({ app: app.id, provider: route.id, label: app.name + ' · ' + route.name + ' / ' + route.model })
        }
      }
      if (!routes.length || state.policy.paused) {
        model.append(hint('需启用企业服务，为已发布应用配置可用的正式模型路由。当前可继续使用本地推断。'))
        return
      }
      const selected = operations[index]
      const candidates = []
      let skipped = 0
      const defaults = new Set(suggestFlow(operations, index).order)
      const scope = node('details', 'ha-scope')
      const summary = node('summary')
      const options = box('ha-options')
      scope.append(summary, hint('勾选与目标相关的查询，最多 32 个、48 KiB。切换选择后请重新核对。'), options)
      for (const [i, op] of operations.entries()) {
        if (op.step.method !== 'GET' || !sameService(selected, op)) continue
        let item
        try { [item] = modelOutline([op]) }
        catch { skipped++; continue }
        const check = Object.assign(node('input'), { type: 'checkbox', disabled: i === index, checked: defaults.has(i) })
        options.append(node('label', 'ha-confirm', check, 'GET ' + item.path + (i === index ? ' · 目标' : '')))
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
      const goal = Object.assign(node('input'), { maxLength: 120, placeholder: '例如，按客户找出本人工单，逐条获取详情' })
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
        summary.textContent = '分析范围 · ' + reads.length + ' / ' + candidates.length + ' 个同服务查询' +
          (skipped ? '，已跳过 ' + skipped + ' 个不适合发送的接口' : '')
        const tooMany = reads.length > 32 || textSize(JSON.stringify(outline)) > 48 * 1024
        consent.disabled = tooMany
        if (tooMany) scope.open = true
        payload.textContent = tooMany ? '范围过大，请减少勾选的接口。' :
          JSON.stringify({ target: position, goal: goal.value.trim() || undefined, operations: outline }, null, 2)
        summary.classList.toggle('ha-excess', tooMany)
      }
      reset()
      options.onchange = route.onchange = goal.oninput = reset
      consent.onchange = () => { call.disabled = !consent.checked }
      model.append(field('授权应用与模型路由', route, '使用该应用的模型调用权限，可能产生费用。'),
        field('业务目标（可选）', goal, '请先移除密钥、个人信息和真实单号。'),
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
    target.onchange = draw
    draw()
  }
  dialog.append(box('sheet', box('cx-header', node('h2', '', '从文档生成连接器'), close),
    node('p', 'hint', '文档在浏览器本地解析。可选 AI 辅助分析，请先脱敏。'), controls, message))
  showDialog(dialog)
}
