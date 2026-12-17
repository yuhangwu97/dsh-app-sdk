// The console shows launch instructions. Business calls run on a separate origin with a member session.
export function releases(ctx) {
  const { state, node, button, icon, admin, flash, select, selected, edit } = ctx
  const { installed } = state.studio
  const origin = state.publishOrigin
  const paused = state.policy?.paused
  const div = (cls, ...children) => node('div', cls, ...children)
  const small = text => node('small', '', text)
  const link = (label, href) => {
    const a = node('a', 'link', label, icon('next'))
    a.href = href
    return a
  }
  if (!installed.length) return div('panel empty',
    node('h2', '', '还没有可发布的应用'),
    node('p', '', '从市场安装应用，在 Agent 编排里配置节点并发布。'),
    link('前往应用市场', '#market'))

  const apps = new Map(state.apps.map(app => [app.id, app]))
  const live = app => app.published && apps.get(app.id)?.enabled && !paused
  const rows = installed.toSorted((a, b) => Number(live(b)) - Number(live(a)))
  let active = rows.find(item => item.id === selected) || rows[0]
  const list = div('rel-list')
  const detail = div('panel rel-detail')
  const find = node('input')
  find.type = 'search'
  find.placeholder = '搜索应用名称或 ID'
  find.setAttribute('aria-label', find.placeholder)
  const aside = div('panel rel-aside',
    div('rel-row', node('h2', '', '应用'), small(rows.filter(live).length + ' 在线 / ' + rows.length + ' 个')),
    find, list)
  const root = div('rel-center')
  if (paused) root.append(div('rel-note', '企业已暂停，暂时无法发布或运行应用。仍可下线现有版本。'))
  if (!origin) root.append(div('rel-note', '当前未配置独立应用服务。请在宿主挂载 createPublishedAppHandler，并为控制台设置 publishOrigin。'))
  root.append(div('rel-layout', aside, detail))

  function badge(app) {
    const label = !app.revision ? '草稿' : !app.published ? '待授权' :
      paused ? '已暂停' : !apps.get(app.id)?.enabled ? '已停用' : '已发布'
    return node('span', 'badge ' + (live(app) ? 'enabled' : app.revision ? 'disabled' : 'waiting'), label)
  }
  function renderList() {
    const term = find.value.trim().toLowerCase()
    const filtered = rows.filter(row => (row.name + ' ' + row.id).toLowerCase().includes(term))
    list.replaceChildren(...filtered.map(row => {
      const item = button('', () => {
        active = row
        select(row.id)
        renderList()
        renderDetail()
      }, 'rel-item')
      item.setAttribute('aria-pressed', String(row.id === active.id))
      item.append(div('', node('strong', '', row.name), small(row.id)), badge(row))
      return item
    }))
    if (!filtered.length) list.append(div('empty', '没有匹配的应用'))
  }
  function channels(app) {
    const web = origin + '/apps/' + app.id + '?tenant=' + state.tenant
    const endpoint = origin + '/api/apps/' + app.id + '/run'
    const tabs = div('mk-switch')
    const code = node('pre')
    code.tabIndex = 0
    const hint = node('p')
    const snippet = node('code')
    code.append(snippet)
    const example = [
      'const response = await fetch(' + JSON.stringify(endpoint) + ', {',
      "  method: 'POST',",
      '  headers: {',
      "    'Content-Type': 'application/json',",
      "    Authorization: 'Bearer ' + process.env.DSH_MEMBER_TOKEN,",
      "    'X-Console-Tenant': " + JSON.stringify(state.tenant),
      '  },',
      '  body: JSON.stringify({ input: "请输入业务内容", requestId: crypto.randomUUID() })',
      '})',
      'const result = await response.json()',
      'if (!response.ok) throw Error(result.code)',
      'console.log(result.requestId, result.revision, result.approvalId)',
    ].join('\n')
    const formats = [
      ['独立网页', web, '成员需要本企业的访问令牌和应用权限。复制链接时只包含应用与企业 ID。'],
      ['API 调用', example, '在 Node.js 服务端配置 DSH_MEMBER_TOKEN。读取 result.output 取得结果，有审批单号时仅作待审草稿。请求号不自动保证业务幂等。'],
      ['嵌入网页', '<iframe src="' + web + '" title="' + app.id + '"\n  width="100%" height="820" loading="lazy"\n  referrerpolicy="no-referrer"></iframe>',
        '默认禁止嵌入。请在应用服务的 embedOrigins 中配置宿主网页的完整 HTTPS 来源，成员在框内输入令牌。'],
    ]
    const copy = button('复制', async () => {
      try {
        await navigator.clipboard.writeText(snippet.textContent)
        if (copy.isConnected) flash('已复制到剪贴板')
      } catch {
        if (!copy.isConnected) return
        const range = document.createRange()
        range.selectNodeContents(snippet)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        flash('已选中内容，请使用系统复制快捷键。')
      }
    }, 'compact')
    const launch = link('打开应用', web)
    launch.className = 'rel-launch'
    launch.target = '_blank'
    launch.rel = 'noopener noreferrer'
    const preview = div('rel-embed')
    const activate = index => {
      preview.replaceChildren()
      if (ctx.demo && index === 2) {
        const toggle = button('预览嵌入效果', () => {
          const current = preview.querySelector('iframe')
          if (current) {
            current.remove()
            toggle.textContent = '预览嵌入效果'
          } else {
            const frame = node('iframe')
            frame.referrerPolicy = 'no-referrer'
            frame.title = app.name + ' · 成员视图'
            frame.src = web
            preview.append(frame)
            toggle.textContent = '关闭预览'
          }
        }, 'compact')
        preview.append(toggle)
      }
      const [label, text, tip] = formats[index]
      code.setAttribute('aria-label', label)
      snippet.textContent = text
      hint.textContent = tip
      Array.from(tabs.children).forEach((item, i) => item.setAttribute('aria-pressed', String(i === index)))
    }
    formats.forEach(([title], i) => tabs.append(button(title, () => activate(i))))
    activate(0)
    return div('rel-channels', div('rel-row', node('h2', '', '访问方式'), launch),
      div('rel-row', tabs, copy), code, hint, preview)
  }
  function renderDetail() {
    const app = active
    const steps = app.publishedSteps || app.steps
    const editFlow = button(admin() ? '进入编排' : '查看编排', () => {
      select(app.id)
      location.hash = 'designer'
    }, 'compact', 'designer')
    const actions = div('rel-actions', editFlow)
    if (admin() && app.revision) {
      actions.append(button('下线', () => edit('下线应用版本', [
        div('detail', node('strong', '', app.name + ' · v' + app.revision), small('企业 · ' + (state.tenantName || state.tenant))),
        node('p', '', '下线后独立网页、API 和嵌入页面都无法继续调用。当前草稿将保留，恢复服务需重新发布。'),
      ], () => ({ type: 'unpublish', id: app.id }), '确认下线'), 'compact rel-withdraw'))
    }
    const flow = div('rel-flow', ...steps.map(step => node('span', '', step.label)))
    detail.replaceChildren(
      div('rel-row', div('rel-title', node('h2', '', app.name), badge(app)), actions),
      small('应用 ID · ' + app.id + '　企业 ID · ' + state.tenant),
      div('rel-version', node('strong', '', app.revision ? '发布版本 v' + app.revision : '草稿'),
        small(steps.length + ' 个节点' + (app.dirty ? ' · 有未发布的修改' : ''))),
      flow)
    if (live(app) && origin) detail.append(channels(app))
    else if (!app.revision) detail.append(div('rel-note', '在编排页核对节点并发布后，即可获取访问方式。'))
    else if (!app.published) detail.append(div('rel-note', '请复核插件授权并重新发布。', link('查看插件', '#plugins')))
    else if (!apps.get(app.id)?.enabled) detail.append(div('rel-note', '该应用已停用。', link('查看应用与预算', '#apps')))
  }

  find.oninput = renderList
  renderList()
  renderDetail()
  return root
}
