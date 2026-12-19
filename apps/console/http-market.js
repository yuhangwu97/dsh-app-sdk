import { httpTemplates } from './http-templates.js'

// Metadata is displayed as text. A market index never supplies navigation, executable code or installation targets.
const display = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : ''
const matches = (values, terms) => {
  const text = values.join(' ').toLowerCase()
  return terms.every(term => text.includes(term))
}

export function openHttpMarket({ node, button, showDialog, designConnector, apply }) {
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
  const templates = button('业务接口模板', () => switchTo(false))
  const plugins = button('DSH 插件目录', () => switchTo(true))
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
  let viewingPlugins = false
  let generation = 0
  let entries
  let limit = 24
  let loading = false

  function card(template) {
    const { category, name, summary, plan } = template
    const { method, path } = plan.request
    const write = method !== 'GET'
    const action = button('使用模板', () => {
      dialog.close()
      apply(structuredClone(template))
    }, 'compact', 'next')
    action.setAttribute('aria-label', '使用模板 · ' + name)
    return node('article', 'hm-card',
      box('hm-line', node('span', 'hm-method hm-' + method, method), caption(category),
        node('span', write ? 'hm-review' : 'hm-read', write ? '写入需审批' : plan.before ? '两步查询' : '只读')),
      node('h3', '', name), node('p', '', summary), node('code', '', path),
      box('hm-line hm-action', caption(template.id), action))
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
      : httpTemplates.filter(({ name, summary, category, id, plan: { before, request } }) =>
        (!scope.value || category === scope.value) &&
        matches([name, summary, category, id, request.method, request.path,
          request.method === 'GET' ? '只读查询' : '业务写入 审批', before ? '串联 两步' : ''], terms))
    count.textContent = '共 ' + rows.length + ' 项'
    if (!rows.length) {
      const clear = button('清除筛选', () => {
        search.value = scope.value = ''
        update()
        search.focus()
      }, 'compact')
      results.replaceChildren(box('hm-empty', '没有匹配的条目。', search.value || scope.value ? clear : null))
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
  function switchTo(usePlugins) {
    viewingPlugins = usePlugins
    templates.setAttribute('aria-pressed', String(!usePlugins))
    plugins.setAttribute('aria-pressed', String(usePlugins))
    info.hidden = usePlugins
    source.hidden = !usePlugins
    search.value = ''
    search.placeholder = usePlugins ? '搜索包名、版本、简介或目录 ID' : '搜索名称、路径或 HTTP 方法'
    search.setAttribute('aria-label', search.placeholder)
    scope.setAttribute('aria-label', usePlugins ? '预置条目匹配' : '业务分类')
    scope.replaceChildren(...(usePlugins
      ? [new Option('全部条目', ''), new Option('匹配预置条目', 'known'), new Option('未匹配预置条目', 'unknown')]
      : [new Option('全部分类', ''), ...Array.from(new Set(httpTemplates.map(t => t.category)), value => new Option(value, value))]))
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
    box('hm-line hm-filters', box('hm-switch', templates, plugins), search, scope),
    info, source, count, results)
  switchTo(false)
  showDialog(dialog)
}
