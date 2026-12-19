// The console shows launch instructions. Business calls run on a separate origin with a member session.
import { appKnowledgeSources, expenseLookups, employeeUrl, hasKnowledgeAnswer, knowledgeFlowProblem } from './designer.js'

export function releases(ctx) {
  const { state, node, button, icon, admin, flash, select, selected, edit } = ctx
  const { installed } = state.studio
  const bindingProblem = (app, steps) => admin() && hasKnowledgeAnswer(steps)
    ? knowledgeFlowProblem(steps, appKnowledgeSources(state.studio, app.id), expenseLookups(state, app.id)) ||
      (app.knowledgeModelReady === false ? '请先选择已授权给此应用的模型。' : '') : ''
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
      paused ? '已暂停' : !apps.get(app.id)?.enabled ? '已停用' : app.canary ? '灰度 ' + app.canary.percent + '%' : '已发布'
    return node('span', 'badge ' + (live(app) ? 'enabled' : app.revision ? 'disabled' : 'waiting'), label)
  }
  function renderList() {
    const term = find.value.trim().toLowerCase()
    const filtered = rows.filter(row => (row.name + ' ' + row.id).toLowerCase().includes(term))
    list.replaceChildren(...filtered.map(row => {
      const item = button('', () => {
        active = row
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
    const web = employeeUrl(state, app)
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
  function snapshot(steps, title) {
    const labels = new Map(steps.map(s => [s.id, s.label]))
    const details = node('details', 'rel-snapshot', node('summary', '', title + ' · ' + steps.length + ' 个节点'))
    for (const step of steps) {
      const outputs = step.next?.map(id => labels.get(id)).join(' / ')
      const settings = [
        step.plugin ?? step.lookup, step.source === 'library' && '企业知识库', step.kind === 'map' && '变量映射',
        step.kind === 'knowledgeAnswer' && '受保护知识问答',
        step.onlyOnError && '仅异常路径复核', step.onError && '成功 / 异常',
        step.conditions?.rules.map(r => [r.field, r.op, r.value].join(' ').trim()).join(step.conditions.mode === 'all' ? ' 且 ' : ' 或 '),
        ...((step.members ?? []).map(m => m.role + ' · ' + m.task)),
        step.repeat && '最多 ' + step.repeat + ' 轮', step.until && '结束条件「' + step.until + '」',
        step.retries && '重试 ' + step.retries + ' 次', outputs && '→ ' + outputs,
      ].filter(Boolean)
      details.append(div('', node('strong', '', step.label), settings.length ? small(settings.join(' · ')) : null,
        step.instruction ? node('p', '', step.instruction) : null,
        step.steps ? snapshot(step.steps, '子流程') : null))
    }
    return details
  }
  function target(app, caption) {
    return div('detail', node('strong', '', app.name + ' · ' + caption),
      small('企业 ' + state.tenant + '　应用 ' + app.id))
  }
  function changeRollout(app) {
    const candidate = app.canary
    const problem = bindingProblem(app, candidate?.steps ?? app.steps)
    if (problem) return flash(problem, true)
    const action = candidate ? '调整比例' : '开始灰度'
    const input = node('input')
    input.type = 'number'
    input.min = '1'
    input.max = '99'
    input.required = true
    input.value = String(candidate?.percent ?? 10)
    const current = candidate ? '灰度 v' + candidate.revision : '已保存草稿'
    edit(action, [
      target(app, '正式 v' + app.revision + ' → ' + current),
      snapshot(candidate?.steps ?? app.steps, current),
      ctx.field('灰度比例（1–99%）', input, '按企业、应用和成员 ID 固定分组。小团队的实际人数比例可能有偏差。'),
      node('p', '', candidate ? '只调整流量，灰度版本内容不变。' : '将冻结当前已保存草稿。后续编辑不会改变灰度版本。'),
    ], () => {
      const percent = Number(input.value)
      if (!Number.isInteger(percent) || percent < 1 || percent > 99) throw Error('请输入 1 到 99 的整数。')
      if (candidate?.percent === percent) throw Error('灰度比例没有变化。')
      return { type: 'rollout', id: app.id, percent }
    }, action)
  }
  function traffic(app) {
    const candidate = app.canary
    if (!candidate) {
      if (!admin() || !live(app)) return null
      const start = button('开始灰度', () => changeRollout(app), 'compact')
      const missing = app.steps.some(step => step.kind === 'plugin' && !state.studio.grants.includes(step.plugin))
      const problem = bindingProblem(app, app.steps)
      start.disabled = !app.dirty || missing || !!problem
      return div('rel-row rel-stage', div('', node('strong', '', '灰度发布'),
        small(problem || (missing ? '请先核对草稿中的插件授权。' :
          app.dirty ? '用已保存的草稿向部分成员开放新版本。' : '先在编排页修改流程并保存草稿。'))), start)
    }
    const meter = node('progress')
    meter.max = 100
    meter.value = candidate.percent
    meter.setAttribute('aria-label', '灰度比例')
    const panel = div('rel-stage',
      div('rel-row', node('strong', '', '灰度 v' + candidate.revision + ' · ' + candidate.percent + '%'),
        node('span', '', '正式 v' + app.revision + ' · ' + (100 - candidate.percent) + '%')),
      meter, snapshot(candidate.steps, '查看灰度版本'))
    const problem = bindingProblem(app, candidate.steps)
    if (problem || !candidate.current) panel.append(div('rel-note', problem || (hasKnowledgeAnswer(candidate.steps)
      ? '请核对灰度版本的知识来源、模型并撤回灰度。'
      : '灰度插件授权已失效，命中灰度的调用会被拒绝。请撤回灰度。')))
    if (admin()) {
      const actions = div('rel-actions')
      if (live(app) && candidate.current && !problem) {
        actions.append(button('调整比例', () => changeRollout(app), 'compact'),
          button('全量发布', () => edit('全量发布', [
            target(app, '灰度 v' + candidate.revision),
            node('p', '', '所有获权成员将使用此灰度版本。旧正式版会进入历史，当前草稿保留。'),
          ], () => ({ type: 'promote', id: app.id }), '确认全量发布'), 'compact'))
      }
      actions.append(button('撤回灰度', () => edit('撤回灰度', [
        target(app, '灰度 v' + candidate.revision),
        node('p', '', '移除灰度快照，保留正式版 v' + app.revision + ' 和当前草稿。已完成的外部操作不会撤销。'),
      ], () => ({ type: 'cancelRollout', id: app.id }), '确认撤回'), 'compact rel-withdraw'))
      panel.append(actions)
    }
    return panel
  }
  function historyPanel(app) {
    const panel = div('rel-history',
      div('rel-row', node('h2', '', '版本历史'), small('保留最近 10 个旧正式版')))
    if (app.canary) panel.append(small('先全量发布或撤回灰度，再回滚正式版。'))
    else if (!live(app)) panel.append(small('仅可回滚在线应用。'))
    for (const entry of app.history) {
      const event = state.events.find(e => e.target === app.id && e.revision === entry.revision &&
        ['publish', 'promote', 'rollback'].includes(e.action))
      const problem = bindingProblem(app, entry.steps)
      const info = div('', snapshot(entry.steps, 'v' + entry.revision))
      if (event) info.append(small(new Date(event.at).toLocaleString('zh-CN') + ' · ' + event.actor +
        (event.action === 'rollback' ? ' · 从 v' + event.sourceRevision + ' 回滚' : '')))
      if (problem || !entry.current) info.append(small(problem || (hasKnowledgeAnswer(entry.steps)
        ? '原知识来源或模型待核对，无法回滚。' : '原插件版本或授权不匹配，无法回滚。')))
      const restore = button('回滚', () => edit('回滚发布版本', [
        target(app, '正式 v' + app.revision + ' → 历史 v' + entry.revision),
        snapshot(entry.steps, '目标版本'),
        node('p', '', (hasKnowledgeAnswer(entry.steps) ? '重新核验知识来源后' : '重新核验插件授权后') +
          '，以新版本号全量发布此快照。当前草稿保留，已完成的外部操作不会撤销。'),
      ], () => ({ type: 'rollback', id: app.id, revision: entry.revision }), '确认回滚'), 'compact')
      restore.setAttribute('aria-label', '回滚至 v' + entry.revision)
      restore.disabled = !!problem || !entry.current || !live(app) || !!app.canary
      panel.append(div('rel-revision', info, restore))
    }
    return panel
  }
  function renderDetail() {
    const app = active
    select(app.id)
    const steps = app.publishedSteps || app.steps
    const editFlow = button(admin() ? '进入编排' : '查看编排', () => {
      select(app.id)
      location.hash = 'designer'
    }, 'compact', 'designer')
    const actions = div('rel-actions', editFlow)
    if (admin() && app.revision) {
      actions.append(button('下线', () => edit('下线应用版本', [
        div('detail', node('strong', '', app.name + ' · v' + app.revision), small('企业 · ' + (state.tenantName || state.tenant))),
        node('p', '', '下线会同时撤回灰度。独立网页、API 和嵌入页面都无法继续调用。当前草稿将保留，恢复服务需重新发布。'),
      ], () => ({ type: 'unpublish', id: app.id }), '确认下线'), 'compact rel-withdraw'))
    }
    const flow = div('rel-flow', ...steps.map(step => node('span', '', step.label)))
    detail.replaceChildren(
      div('rel-row', div('rel-title', node('h2', '', app.name), badge(app)), actions),
      small('应用 ID · ' + app.id + '　企业 ID · ' + state.tenant),
      div('rel-version', node('strong', '', app.revision ? '发布版本 v' + app.revision : '草稿'),
        small(steps.length + ' 个节点' + (app.dirty ? ' · 有未发布的修改' : ''))),
      flow)
    const stage = traffic(app)
    if (stage) detail.append(stage)
    if (app.history?.length) detail.append(historyPanel(app))
    if (live(app) && origin) detail.append(channels(app))
    else if (!app.revision) detail.append(div('rel-note', '在编排页核对节点并发布后，即可获取访问方式。'))
    else if (!app.published) detail.append(hasKnowledgeAnswer(steps)
      ? div('rel-note', '请核对知识来源、连接器授权和当前默认模型，再到编排页重新发布。')
      : div('rel-note', '请复核插件授权并重新发布。', link('查看插件', '#plugins')))
    else if (!apps.get(app.id)?.enabled) detail.append(div('rel-note', '该应用已停用。', link('查看应用与预算', '#apps')))
  }

  find.oninput = renderList
  renderList()
  renderDetail()
  return root
}
