import { afterSummary } from './connector-review.js'
import { parents } from './http-canvas.js'
import { httpTemplates } from './http-templates.js'

// Metadata is displayed as text. A market index never supplies navigation, executable code or installation targets.
const display = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : ''
const matches = (values, terms) => {
  const text = values.join(' ').toLowerCase()
  return terms.every(term => text.includes(term))
}
const stepsOf = plan => [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
const systemLabel = step => step.service ? '系统 ' + step.service.slice(-1) : '主系统'
const format = 'dsh.http-template/1'
// Reject settings files and literal values locally, before sending the
// candidate to the workbench. The server still validates the entire plan.
const fileKeys = new Set(('format name revision plan before steps request receiptPath service independent sourceStep method path when field op value ' +
  'otherwise autoRepairResponse review label retry eachLimit onError mode extra params in from type required responsePath list owner tenant user id outputs alias transform contract original').split(' '))
function readTemplate(document) {
  const data = JSON.parse(document, (_, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      if (Object.keys(item).some(key => !fileKeys.has(key))) throw Error('FORMAT')
      if (Object.hasOwn(item, 'service') && (typeof item.service !== 'string' || !/^service[2-6]$/.test(item.service))) throw Error('FORMAT')
      if (item.value !== undefined && item.value !== '' &&
          (!['previous', 'input'].includes(item.from) || !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(item.value)))
        throw Error('LITERAL')
    }
    return item
  })
  if (data?.format !== format) throw Error('FORMAT')
  return JSON.stringify(data)
}

function portable({ name, revision, plan }) {
  const copy = structuredClone(plan)
  for (const step of stepsOf(copy)) {
    for (const p of step.params) if (p.from === 'constant') p.value = ''
    if (step.when) for (const rule of [step.when, ...step.when.extra ?? []]) rule.value = ''
  }
  if (copy.review) copy.review = { label: '业务结果审批' }
  return { format, name, revision, plan: copy }
}

export function openHttpMarket({ node, button, showDialog, designConnector, apply, vault = [], privateId }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const caption = text => node('small', '', text)
  const dialog = node('dialog', 'hm')
  dialog.setAttribute('aria-label', '连接器模板市场')
  const search = node('input')
  search.type = 'search'
  search.autocomplete = 'off'
  search.maxLength = 128
  search.autofocus = true
  const scope = node('select')
  const results = box('hm-results')
  const count = caption('')
  count.setAttribute('role', 'status')
  const templates = button('业务接口模板', () => switchTo('builtin'))
  const privateTab = button('企业私有模板', () => switchTo('private'))
  const plugins = button('DSH 插件目录', () => switchTo('plugins'))
  const close = button('关闭', () => dialog.close(), 'compact', 'close')
  const info = caption('内置模板使用示例接口。选择后可修改路径、参数和响应，再绑定实际服务与凭据。')
  const notice = caption('')
  notice.setAttribute('role', 'status')
  const more = button('加载更多', () => { limit += 24; draw() }, 'compact')
  const file = node('input')
  file.type = 'file'
  file.accept = '.json,application/json'
  file.setAttribute('aria-label', '选择 DSH 格式 1 索引 JSON')
  const reset = button('查看预置目录', () => loadPlugins(), 'compact')
  const management = node('a', 'hm-management', '打开插件管理中心 →')
  management.href = '#plugins'
  management.onclick = () => dialog.close()
  const source = box('hm-source',
    box('hm-line', node('strong', '', '导入 DSH 索引'), file, reset, management),
    caption('可选 DSH format 1 JSON，最大 1 MiB。文档发往当前工作台校验，仅读取目录信息，不访问索引中的网址。请勿上传凭据。'),
    caption('仅标记包名、版本和来源匹配的预置条目。安装与授权状态请到插件管理中心核对。'), notice)
  const local = vault.filter(row => row.live?.config.plan).flatMap(({ id, live, draft, previous }) =>
    [live, previous].filter(slot => slot?.config.plan).map(slot => ({
      id, revision: slot.revision, name: slot.config.name, plan: slot.config.plan,
      category: slot.config.plan.request.method === 'GET' ? '查询' : '写入',
      summary: slot === live ? '在线版本 ' + live.revision + (draft ? ' · 另有未发布草稿' : '')
        : '上一版本 ' + slot.revision + ' · 可另存，不影响当前应用',
    })))
  const upload = node('input')
  upload.type = 'file'
  upload.accept = '.json,application/json'
  upload.setAttribute('aria-label', '选择 HTTP 模板 JSON')
  const transferStatus = caption('')
  transferStatus.setAttribute('role', 'status')
  const transfer = box('hm-source',
    box('hm-line', node('strong', '', '导入 HTTP 模板'), upload, caption(format + ' · 最大 256 KiB')),
    caption('本企业已发布的 HTTP 连接器可直接另存。导入文件会发往当前工作台校验，请勿上传含凭据的文件。'),
    transferStatus)
  let viewingPrivate = false
  let transferGeneration = 0
  let viewingPlugins = false
  let generation = 0
  let entries
  let limit = 24
  let loading = false

  function preview(template, mode) {
    transferGeneration++
    transferStatus.textContent = ''
    const { name, revision, plan } = template
    const exporting = mode === 'export'
    const importing = mode === 'import'
    const title = exporting ? '导出模板' : importing ? '导入模板预览' : '另存为新连接器'
    const review = node('dialog', 'hm hm-review-dialog')
    review.setAttribute('aria-label', title)
    const cancel = button('返回', () => review.close(), 'compact')
    const steps = stepsOf(plan)
    const multi = steps.some(step => step.service)
    const content = box('hm-results')
    for (const [i, step] of steps.entries()) {
      const fixed = step.params.filter(p => p.from === 'constant').map(p => p.in + ' · ' + p.name)
      const bindings = step.params.filter(p => p.from === 'previous').map(p => '第 ' + (p.sourceStep ?? i) + ' 步 ' + p.value + ' → ' + p.in + '.' + p.name)
      content.append(box('hm-step',
        node('code', '', (i + 1) + '. ' + (multi ? systemLabel(step) + ' · ' : '') + step.method + ' ' + step.path),
        bindings.length ? caption(bindings.join('、')) : step.independent ? caption('独立起点') : null,
        step.retry ? caption('服务异常最多重试 ' + step.retry + ' 次') : null,
        step.eachLimit ? caption('最多处理前 ' + step.eachLimit + ' 条') : null,
        step.onError === 'skip' ? caption('跳过单条服务异常（500、502、503）') : null,
        step.when ? caption('条件 · ' + [step.when, ...step.when.extra ?? []].map(c => c.field + ' ' + c.op).join(step.when.mode === 'any' ? ' 或 ' : ' 且 ') +
          (step.when.otherwise ? '，否则请求 ' + step.when.otherwise : '，不匹配时跳过')) : null,
        fixed.length ? caption('固定参数 · ' + fixed.join('、')) : null,
        caption('输出 · ' + step.outputs.map(o => o.alias).join('、'))))
    }
    if (plan.autoRepairResponse) content.append(node('div', 'hm-step', '已开启 GET 响应层级自动适配'))
    if (plan.review) content.append(node('div', 'hm-step', '结果审批 · ' + plan.review.label))
    if (plan.review?.after) content.append(caption(afterSummary(plan.review.after)))
    if (plan.receiptPath) content.append(node('code', 'hm-step', '回执 · GET ' + plan.receiptPath))
    const confirm = button(exporting ? '确认下载 JSON' : '新建连接器副本', () => {
      if (exporting) {
        const link = node('a')
        link.href = URL.createObjectURL(new Blob([JSON.stringify(template)], { type: 'application/json' }))
        link.download = 'http-' + revision + '.template.json'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1500)
        review.close()
        return
      }
      const base = importing ? 'http_import' : template.id.slice(0, 40) + '_copy'
      let id = base
      for (let i = 2; vault.some(row => row.id === id); i++) id = base + '_' + i
      review.close()
      dialog.close()
      apply({ id, app: '', name, plan: structuredClone(plan) })
    }, 'primary')
    const matching = importing && local.find(row => row.name === name)
    const differences = []
    if (matching) {
      const current = stepsOf(portable(matching).plan)
      const keys = [...fileKeys].sort()
      for (let i = 0; i < Math.max(current.length, steps.length); i++) {
        if (!current[i] || !steps[i]) differences.push((steps[i] ? '新增' : '移除') + '第 ' + (i + 1) + ' 步')
        else if (JSON.stringify(current[i], keys) !== JSON.stringify(steps[i], keys)) differences.push('第 ' + (i + 1) + ' 步配置变化')
      }
      if (Boolean(matching.plan.review) !== Boolean(plan.review)) differences.push('结果审批变化')
      if (!!matching.plan.autoRepairResponse !== !!plan.autoRepairResponse) differences.push('响应层级自动适配设置变化')
      if (matching.plan.receiptPath !== plan.receiptPath) differences.push('回执路径变化')
    }
    review.append(box('hm-line hm-heading', node('h2', '', title), cancel),
      box('', node('strong', '', name), caption('来源版本 · ' + revision)),
      ...(matching ? [caption(matching.revision === revision ? '本企业已有同名同版本条目，将另存副本。'
        : '已存在同名的其他版本 ' + matching.revision + '，请核对步骤后另存。')] : []),
      differences.length ? caption('与本地同名在线模板比较 · ' + differences.join('、')) : null,
      content,
      box('hm-source', caption(multi ? '模板只保留系统编号。请逐个配置地址和凭据，并重新设置应用绑定和授权范围。'
        : '服务地址、凭据、应用绑定和授权范围均须重新配置。'),
        caption(mode === 'copy' ? '副本会保留固定业务参数与条件值，请在设计器中复核。'
          : '固定参数和条件比较值已清空，使用前须补填。' + (plan.review ? '审批标题已重置。跨环境模板不携带后续写入与补偿应用，使用前请重新绑定。' : '')),
        caption(exporting ? '文件含名称、版本、接口路径和字段映射。请确认其中没有敏感信息，再下载分享。'
          : '请核对来源和所有路径。下一步仅打开设计器，需手动保存并发布，原版本保持不变。')),
      box('hm-line hm-confirm', confirm))
    showDialog(review)
  }

  async function validateTemplate(selected, template) {
    const current = ++transferGeneration
    const valid = () => current === transferGeneration && dialog.open && dialog.isConnected
    upload.value = ''
    transferStatus.classList.remove('hm-error')
    transferStatus.textContent = '正在校验模板…'
    try {
      if (selected && (!selected.size || selected.size > 256 * 1024)) throw Error('SIZE')
      const document = selected ? readTemplate(await selected.text()) : JSON.stringify(portable(template))
      if (!valid()) return
      const result = await designConnector({ method: 'httpTemplate', document })
      if (!valid()) return
      if (result?.template?.format !== format) throw Error('FORMAT')
      preview(result.template, selected ? 'import' : 'export')
    } catch (error) {
      if (!valid()) return
      transferStatus.classList.add('hm-error')
      transferStatus.textContent = error.message === 'SIZE' ? '请选择非空且不超过 256 KiB 的 JSON 文件。'
        : error.message === 'LITERAL' ? '请先清空固定参数与分支条件中的比较值。'
        : error.message === 'FORMAT' ? '请选择本页导出的 HTTP 模板，文件中不得包含服务地址、凭据或授权配置。'
        : error.message === 'DENIED' ? '请核对当前工作台的管理员权限。'
        : '模板校验未通过。请使用本页导出的 ' + format + '，检查路径、字段映射及文件中是否含有固定值。'
    }
  }
  upload.onchange = () => { if (upload.files[0]) validateTemplate(upload.files[0]) }

  function card(template) {
    const { category, name, summary, plan } = template
    const { method, path } = plan.request
    const write = method !== 'GET'
    const actions = box('hm-line hm-action')
    if (viewingPrivate) {
      actions.append(button('导出模板', () => validateTemplate(null, template), 'compact'),
        button('查看并另存', () => preview(template, 'copy'), 'compact', 'next'))
    } else {
      const action = button('使用模板', () => {
        dialog.close()
        apply(structuredClone(template))
      }, 'compact', 'next')
      action.setAttribute('aria-label', '使用模板 · ' + name)
      actions.append(caption(template.id), action)
    }
    const steps = stepsOf(plan)
    return node('article', 'hm-card',
      box('hm-line', node('span', 'hm-method hm-' + method, method), caption(category),
        node('span', write ? 'hm-review' : 'hm-read', write ? '写入需审批' : plan.review ? '结果需审批' : steps.length > 1 ? steps.length + ' 步查询' : '只读')),
      node('h3', '', name), viewingPrivate ? caption(template.id) : null,
      node('p', '', summary), steps.some(s => s.independent)
        ? caption(steps.filter((s, i) => !parents(s, i).length).length + ' 个并行起点 · ' +
          steps.filter((s, i) => parents(s, i).length > 1).length + ' 个汇合节点')
        : steps.some(s => s.service) ? caption(steps.map(systemLabel).join(' → ')) : null,
      node('code', '', path), actions)
  }

  function plugin(row) {
    const id = display(row.catalogId)
    return node('article', 'hm-plugin',
      box('hm-line', node('strong', '', display(row.name)), node('code', '', display(row.version)),
        node('span', id ? 'hm-read' : 'hm-muted', id ? '匹配预置条目' : '未匹配预置条目')),
      node('p', '', display(row.summary) || '索引未提供简介。'), id ? caption('目录 ID · ' + id) : undefined)
  }

  function draw() {
    const terms = search.value.trim().toLowerCase().split(/\s+/)
    results.classList.toggle('hm-cards', !viewingPlugins)
    more.hidden = true
    if (viewingPlugins && !entries) {
      results.replaceChildren()
      count.textContent = loading ? '正在校验索引…' : '暂无目录结果'
      return
    }
    const rows = viewingPlugins
      ? entries.filter(row =>
        (!scope.value || !!row.catalogId === (scope.value === 'known')) &&
        matches([row.name, row.version, row.summary, row.catalogId], terms))
      : (viewingPrivate ? local : httpTemplates).filter(({ name, summary, category, id, plan }) =>
        (!scope.value || category === scope.value) &&
        matches([name, summary, category, id, plan.request.method, plan.receiptPath,
          plan.review ? '人工审批 ' + plan.review.label : '',
          ...stepsOf(plan).flatMap(s => [s.path, s.retry ? '异常重试' : '', s.eachLimit ? '循环' : '', s.onError === 'skip' ? '跳过异常' : '', s.independent ? '并行 汇合' : '', ...s.params.map(p => p.name), s.when?.otherwise, s.when ? '条件' : '', s.service ? '跨系统 ' + systemLabel(s) : '主系统']),
          plan.request.method === 'GET' ? '只读查询' : '业务写入 审批', plan.before || plan.steps ? '串联 多步' : ''], terms))
    count.textContent = '共 ' + rows.length + ' 项'
    if (!rows.length) {
      const clear = button('清除筛选', () => {
        search.value = scope.value = ''
        update()
        search.focus()
      }, 'compact')
      results.replaceChildren(box('hm-empty', viewingPrivate && !local.length
        ? '发布 HTTP 连接器后即可在此复用。也可先导入模板文件。' : '没有匹配的条目。', search.value || scope.value ? clear : null))
      return
    }
    results.replaceChildren(...rows.slice(0, limit).map(viewingPlugins ? plugin : card))
    more.hidden = rows.length <= limit
    more.textContent = '再显示 ' + Math.min(24, rows.length - limit) + ' 项'
    if (!more.hidden) results.append(more)
  }
  function update() {
    limit = 24
    draw()
    results.scrollTop = 0
  }
  function switchTo(tab) {
    const usePlugins = tab === 'plugins'
    viewingPlugins = usePlugins
    viewingPrivate = tab === 'private'
    transferGeneration++
    transferStatus.textContent = ''
    transfer.hidden = !viewingPrivate
    templates.setAttribute('aria-pressed', String(tab === 'builtin'))
    privateTab.setAttribute('aria-pressed', String(viewingPrivate))
    plugins.setAttribute('aria-pressed', String(usePlugins))
    info.hidden = tab !== 'builtin'
    source.hidden = !usePlugins
    search.value = ''
    search.placeholder = usePlugins ? '搜索包名、版本、简介或目录 ID' : '搜索名称、路径或 HTTP 方法'
    search.setAttribute('aria-label', search.placeholder)
    scope.setAttribute('aria-label', usePlugins ? '预置条目匹配' : '业务分类')
    scope.replaceChildren(...(usePlugins
      ? [new Option('全部条目', ''), new Option('匹配预置条目', 'known'), new Option('未匹配预置条目', 'unknown')]
      : [new Option('全部分类', ''), ...Array.from(new Set((viewingPrivate ? local : httpTemplates).map(t => t.category)), value => new Option(value, value))]))
    if (usePlugins && !entries && !loading) loadPlugins()
    else update()
  }
  async function loadPlugins(selected) {
    const current = ++generation
    const valid = () => current === generation && dialog.open && dialog.isConnected
    loading = true
    entries = undefined
    file.value = ''
    notice.classList.remove('hm-error')
    notice.textContent = selected ? '正在校验本地索引…' : '正在读取预置目录…'
    update()
    try {
      const command = { method: 'dshMarket' }
      if (selected) {
        if (!selected.size || selected.size > 1024 * 1024) throw Error('SIZE')
        command.document = await selected.text()
        if (!valid()) return
        if (!command.document.trim()) throw Error('SIZE')
      }
      const result = await designConnector(command)
      if (!valid()) return
      if (!Array.isArray(result?.plugins)) throw Error('INVALID_OUTPUT')
      entries = result.plugins
      notice.textContent = (selected ? '本地索引 · ' + display(selected.name) : 'SDK 预置目录') +
        ' · ' + entries.length + ' 项'
    } catch (error) {
      if (!valid()) return
      notice.classList.add('hm-error')
      notice.textContent = error.message === 'SIZE' ? '请选择非空且不超过 1 MiB 的 JSON 文件。'
        : error.message === 'QUOTA_EXCEEDED' ? '索引过大，请精简至 2,000 条以内。'
        : selected ? '索引校验失败，请核对 DSH format 1 结构和目录权限。' : '预置目录读取失败，请刷新或重新登录。'
    } finally {
      if (valid()) {
        loading = false
        if (viewingPlugins) update()
      }
    }
  }
  file.onchange = () => { if (file.files[0]) loadPlugins(file.files[0]) }
  search.oninput = scope.onchange = update
  dialog.append(box('hm-line hm-heading', node('h2', '', '连接器模板市场'), close),
    box('hm-line hm-filters', box('hm-switch', templates, privateTab, plugins), search, scope),
    info, source, transfer, count, results)
  const current = privateId && local.find(t => t.id === privateId)
  switchTo(current ? 'private' : 'builtin')
  showDialog(dialog)
  if (current) preview(current, 'copy')
}
