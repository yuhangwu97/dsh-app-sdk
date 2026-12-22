import { appKnowledgeSources } from './designer.js'

// Keep filters and all displayed tenant data scoped to the current render.
const stepNames = { map: '变量映射', team: '多 Agent', branch: '条件分支', retrieve: '检索', knowledgeAnswer: '受保护知识问答', agent: 'Agent', plugin: '插件', subflow: '子流程', review: '复核' }
const appSymbols = {
  'connector-lookup': 'report', intake: 'money', triage: 'designer', brief: 'report',
  policy: 'report', support: 'members', expense: 'money',
  privacy: 'audit', summary: 'overview', handoff: 'approvals',
}

function designerLink({ button, select }, id, text) {
  return button(text, () => {
    select(id)
    location.hash = 'designer'
  }, 'compact', 'next')
}

function listing(ctx, { tabs, placeholder, categories, render, layout }) {
  const { node, button, admin } = ctx
  const search = node('input')
  search.type = 'search'
  search.placeholder = placeholder
  search.setAttribute('aria-label', placeholder)
  const filters = node('div', 'mk-switch')
  const controls = node('div', 'mk-controls')
  if (categories) {
    const category = node('select')
    category.setAttribute('aria-label', '应用分类')
    category.add(new Option('全部分类', ''))
    for (const value of categories) category.add(new Option(value, value))
    category.onchange = update
    controls.append(category)
  }
  const list = node('div', layout)
  const empty = node('div', 'panel empty')
  const status = node('span', 'mk-count')
  status.setAttribute('role', 'status')
  let current = tabs[0][0]
  function update() {
    const term = search.value.trim().toLowerCase()
    const category = controls.querySelector('select')?.value
    const rows = render(current, term, category)
    for (const item of filters.children)
      item.setAttribute('aria-pressed', String(item.value === current))
    status.textContent = '共 ' + rows.length + ' 项'
    list.replaceChildren(...rows)
    empty.hidden = rows.length > 0
    if (rows.length) return
    const reset = button(term || category ? '清除筛选' : tabs[0][1], () => {
      if (!term && !category) current = tabs[0][0]
      search.value = ''
      if (categories) controls.querySelector('select').value = ''
      update()
      search.focus()
    }, 'compact')
    empty.replaceChildren(current === 'installed' && !term && !category
      ? '当前企业还没有安装应用。' : '没有匹配的结果。', reset)
  }
  for (const [key, title, count] of tabs) {
    const item = button(title, () => { current = key; update() })
    item.value = key
    item.append(node('span', '', String(count)))
    filters.append(item)
  }
  search.oninput = update
  controls.append(search)
  update()
  return node('section', 'mk-root',
    node('div', 'mk-toolbar', filters, controls),
    node('div', 'mk-caption', status, admin() ? null : '当前角色仅可查看'),
    list, empty)
}

function install(ctx, template) {
  const { state, node, idInput, textInput, field, edit, toUnits } = ctx
  const exists = value => state.apps.some(app => app.id === value)
  const id = idInput()
  const name = textInput(template.name)
  const budget = textInput('0')
  budget.inputMode = 'decimal'
  id.value = template.id
  for (let i = 2; exists(id.value); i++) id.value = template.id + '-' + i
  const source = node('select')
  const route = node('select')
  const bindings = node('div', 'mk-install-pair')
  const modelField = field('应用模型路由', route, '安装不会发布应用或发起模型调用。')
  const sourceField = field('知识来源', source, '选择来源可直接创建受保护知识问答草稿。')
  const summary = node('small')
  function refreshSources() {
    const sources = template.id === 'policy' ? appKnowledgeSources(state.studio, id.value) : []
    const routes = state.models.providers.filter(row => !state.models.disabled?.includes(row.id) &&
      (!row.apps || row.apps.includes(id.value)))
    source.replaceChildren(new Option('保留原模板流程', ''), ...sources.map(row =>
      new Option(row.name + ' · ' + row.ref + ' · v' + row.revision, row.ref)))
    route.replaceChildren(new Option('继承企业默认，发布前核对', ''), ...routes.map(row =>
      new Option(row.name + ' · ' + row.model + ' · ' + row.id, row.id)))
    if (routes.length === 1) route.value = routes[0].id
    function refreshDraft() {
      const protectedDraft = !!source.value
      summary.textContent = '安装到 ' + (state.tenantName || state.tenant) + ' · ' +
        (protectedDraft ? '受保护知识问答草稿' : template.steps.length + ' 个步骤')
      if (protectedDraft) bindings.append(modelField)
      else modelField.remove()
    }
    bindings.replaceChildren(...(sources.length ? [sourceField] : []))
    source.onchange = refreshDraft
    refreshDraft()
  }
  id.addEventListener('input', refreshSources)
  refreshSources()
  const plugins = requiredPlugins(state.studio, template.steps)
  const pending = plugins.some(item => item.blocked)
  edit('安装应用', [
    node('div', 'detail', node('strong', '', template.name),
      summary,
      pending ? node('small', '', '部分插件尚未授权或接入，发布前请在插件中心处理。') : null),
    node('div', 'mk-install-pair', field('应用名称', name),
      field('应用 ID', id, '仅限 1 至 64 位字母、数字、短横线或下划线。')),
    bindings,
    field('预算上限（元）', budget, '支持最多六位小数，之后可在“应用与预算”中调整。'),
    node('small', '', '安装后前往 Agent 编排核对步骤，发布后才能调用这个流程。'),
  ], () => {
    if (!name.value.trim()) throw Error('请输入应用名称。')
    if (exists(id.value)) throw Error('该应用 ID 已存在，请换一个。')
    const amount = toUnits(budget.value.trim())
    if (amount === null) throw Error('请输入有效预算金额，最多六位小数。')
    const knowledge = source.value ? { ref: source.value, provider: route.value || undefined } : undefined
    return { type: 'install', template: template.id, name: name.value.trim(), id: id.value, budget: amount, knowledge }
  }, '确认安装')
}

function requiredPlugins(studio, steps) {
  const ids = new Set(steps.map(step => step.plugin ?? step.lookup).filter(Boolean))
  return [...ids].map(id => {
    const plugin = studio.plugins.find(item => item.id === id)
    return { id, blocked: !plugin?.available || !studio.grants.includes(id) }
  })
}

function appCard(ctx, template, instance) {
  const { state, node, icon, button, admin, money } = ctx
  const { studio } = state
  const owned = studio.installed.filter(row => row.template === template.id)
  const app = instance && state.apps.find(row => row.id === instance.id)
  const { steps } = instance || template
  const title = app?.name || instance?.name || template.name
  const status = instance
    ? node('span', 'badge ' + (!app?.enabled ? 'disabled' : instance.published ? 'enabled' : 'waiting'),
        !app?.enabled ? '已停用' : instance.published ? '已发布' : '草稿')
    : owned.length ? node('span', 'badge enabled', '已安装 ' + owned.length) : null
  const summary = instance && app
    ? node('p', 'mk-description', '模板 · ' + template.name,
        node('small', '', 'ID ' + app.id + ' · 预算 ' + money(app.budget)),
        instance.dirty ? node('small', 'mk-warning', '含未发布的更改，下方展示草稿。') : null)
    : node('p', 'mk-description', template.summary)
  const header = node('div', 'mk-header',
    node('span', 'mk-mark mk-' + template.id, icon(appSymbols[template.id] || 'apps')),
    node('div', 'mk-title', node('small', '', template.category), node('h2', '', title)),
    status)
  const timeline = node('ol', 'mk-steps')
  for (const step of steps) {
    timeline.append(node('li', '',
      node('strong', '', step.label),
      node('small', '', stepNames[step.kind] + (step.plugin ? ' · ' + step.plugin : '') +
        (step.conditions ? ' · ' + step.conditions.rules.length + ' 个条件' : '') +
        (step.onError ? ' · 含异常分支' : step.onlyOnError ? ' · 仅异常路径复核' : '')),
      step.instruction ? node('p', '', step.instruction) : null))
  }
  const deps = requiredPlugins(studio, steps)
  const blocked = deps.filter(item => item.blocked)
  const detail = node('details', 'mk-detail',
    node('summary', '', icon('next'), '查看步骤', node('small', '', steps.length + ' 个节点')),
    timeline)
  if (deps.length) {
    const href = node('a', 'link', '前往插件中心', icon('next'))
    href.href = '#plugins'
    detail.append(node('div', 'mk-deps',
      node('small', '', '所需插件 · ' + deps.map(p => p.id).join('、')), href))
  }
  const footer = node('div', 'mk-footer')
  if (instance) {
    const manage = node('a', 'link', '应用与预算')
    manage.href = '#apps'
    footer.append(manage, designerLink(ctx, instance.id, admin() ? '进入编排' : '查看编排'))
  } else {
    if (owned.length === 1) footer.append(designerLink(ctx, owned[0].id, admin() ? '进入编排' : '查看编排'))
    else if (owned.length > 1) {
      const choices = node('details', 'mk-copies', node('summary', '', '选择已安装应用'))
      for (const item of owned) choices.append(designerLink(ctx, item.id, item.name + ' · ' + item.id))
      footer.append(choices)
    } else footer.append(node('small', '', deps.length ? deps.length + ' 个插件' : '无需插件'))
    if (admin()) footer.append(button(owned.length ? '再装一份' : '安装应用', () => install(ctx, template),
      owned.length ? 'compact' : 'primary', 'plus'))
  }
  return node('article', 'panel mk-card', header, summary,
    blocked.length ? node('small', 'mk-warning', '等待插件接入或授权 · ' + blocked.map(p => p.id).join('、')) : null,
    detail, footer)
}

export function market(ctx) {
  const { catalog, installed } = ctx.state.studio
  const catalogById = new Map(catalog.map(item => [item.id, item]))
  return listing(ctx, {
    tabs: [['catalog', '全部模板', catalog.length], ['installed', '已安装', installed.length]],
    categories: new Set(catalog.map(item => item.category)),
    placeholder: '搜索名称、ID 或步骤',
    layout: 'mk-grid',
    render(view, term, category) {
      return (view === 'installed' ? installed : catalog).flatMap(row => {
        const instance = view === 'installed' ? row : null
        const template = instance ? catalogById.get(row.template) || {
          id: row.template, name: row.template, category: row.template.startsWith('private-') ? '私有模板' : '历史模板',
        } : row
        const tags = [row.id, row.name, template.name, template.category, template.summary,
          ...row.steps.flatMap(step => [step.label, step.plugin, step.lookup])]
        if ((category && category !== template.category) || !tags.join(' ').toLowerCase().includes(term)) return []
        return [appCard(ctx, template, instance)]
      })
    },
  })
}

function grant(ctx, plugin, enabled, affected) {
  const { edit, node, state } = ctx
  const published = affected.filter(row => row.published)
  const verb = enabled ? '批准' : '撤销'
  edit(verb + '插件授权', [
    node('div', 'detail', node('strong', '', plugin.name + ' @ ' + plugin.version),
      node('small', '', '当前企业 · ' + (state.tenantName || state.tenant)),
      node('code', '', plugin.tools.join('、') || '无工具'),
      node('details', '', node('summary', '', '授权范围摘要'), node('code', '', plugin.pin))),
    node('p', '', enabled
      ? '请核对版本和工具范围。批准后，当前企业的应用可在编排中使用此插件。'
      : '撤销后，正式版引用此插件的应用将下线。仅灰度版引用时只撤回灰度。草稿保留。'),
    node('div', 'detail', '涉及 ' + affected.length + ' 个应用，其中 ' + published.length + ' 个应用的正式版或灰度版引用此插件。',
      ...affected.map(item => node('small', '', item.name + ' · ' + item.id + ' · ' + item.scope))),
  ], () => ({ type: 'grant', id: plugin.id, enabled, pin: plugin.pin }), '确认' + verb)
}

function manageExtension(ctx, plugin, affected, type) {
  const { node, edit, state, field } = ctx
  const lock = type === 'pluginLock'
  const remove = type === 'pluginRemove'
  const verb = lock ? (plugin.locked ? '解锁' : '锁定') : remove ? '卸载' : plugin.installed ? '升级' : '安装'
  const versions = remove || lock ? [plugin] : plugin.offers
  const select = node('select')
  for (const row of versions) select.add(new Option('v' + row.version, row.pin))
  const selected = () => versions.find(row => row.pin === select.value)
  const detail = node('div', 'detail mk-release')
  function update() {
    const item = selected()
    detail.replaceChildren(node('strong', '', item.name + ' @ ' + item.version),
      node('p', '', item.summary), node('small', '', '工具 · ' + item.tools.join('、')),
      node('details', '', node('summary', '', '核对版本指纹'),
        node('small', '', '制品 SHA-256'), node('code', '', item.integrity),
        node('small', '', '授权指纹'), node('code', '', item.pin)))
  }
  select.onchange = update
  update()
  const impact = affected.filter(row => row.published)
  const warning = lock
    ? (plugin.locked ? '解锁后可升级或卸载，当前授权保持不变。' : '锁定后不能升级或卸载。管理员仍可随时撤销授权。')
    : remove ? '卸载将移除当前企业的版本和授权。共享制品由宿主管理。'
      : '仅安装所选版本，完成后需单独批准授权。制品准备过程中请勿重复提交。'
  edit(verb + '插件', [
    node('p', '', '当前企业 · ' + (state.tenantName || state.tenant) +
      (plugin.installed ? '　当前版本 v' + plugin.version : '')),
    !lock && !remove ? field('目标版本', select) : null,
    detail,
    node('p', '', warning),
    !lock && plugin.installed ? node('div', 'detail',
      node('strong', '', '旧授权失效，正式版依赖此插件的应用将下线。仅灰度版依赖时撤回灰度。'),
      node('small', '', '涉及 ' + impact.length + ' 个在线应用，草稿保留。'),
      ...impact.map(row => node('small', '', row.name + ' · ' + row.id + ' · ' + row.scope))) : null,
  ].filter(Boolean), () => ({
    type, id: plugin.id, pin: selected().pin, ...(lock ? { locked: !plugin.locked } : {}),
  }), '确认' + verb)
}

function extensionActions(ctx, plugin, affected, action) {
  const { node, button, state, admin } = ctx
  const changes = node('div', 'mk-administration')
  if (action) changes.append(action)
  if (!admin()) return changes
  function add(label, type, blocked, cls = 'compact') {
    const b = button(label, () => manageExtension(ctx, plugin, affected, type), cls)
    b.disabled = !!blocked
    if (blocked) b.title = plugin.locked ? '请先解锁当前版本' : '请先恢复企业业务'
    changes.append(b)
  }
  if (!plugin.installed) add('安装插件', 'pluginInstall', state.policy.paused, 'primary')
  else {
    if (plugin.offers.length) add('升级', 'pluginUpgrade', plugin.locked || state.policy.paused)
    add(plugin.locked ? '解锁版本' : '锁定版本', 'pluginLock')
    add('卸载', 'pluginRemove', plugin.locked, 'mk-revoke')
  }
  return changes
}

function pluginCard(ctx, plugin, affected) {
  const { state, node, icon, button, admin } = ctx
  const granted = state.studio.grants.includes(plugin.id)
  const native = ['redact', 'text-stats'].includes(plugin.id)
  const source = plugin.managed ? '企业受信目录' : native ? 'SDK 内置' : plugin.available ? '宿主接入' : 'npm 目录'
  const status = plugin.managed && !plugin.installed ? '可安装' : !plugin.available ?
    (plugin.installed ? '版本失效' : '未接入') : granted ? '已批准' : '待批准'
  const action = admin() && (plugin.available || granted)
    ? button(granted ? '撤销授权' : '批准授权', () => grant(ctx, plugin, !granted, affected),
        granted ? 'mk-revoke' : 'primary')
    : null
  if (action && !granted && state.policy.paused) {
    action.disabled = true
    action.title = '企业暂停期间不能批准新授权'
  }
  const tags = node('div', 'mk-tags',
    ...plugin.tools.map(name => node('code', '', name)))
  if (!plugin.tools.length) tags.append(node('small', '', '无可调用工具'))
  const details = affected.length
    ? node('details', 'mk-detail',
        node('summary', '', icon('next'), '涉及 ' + affected.length + ' 个应用',
          node('small', '', '已发布 ' + affected.filter(row => row.published).length)),
        node('div', 'mk-affected', ...affected.map(row => designerLink(ctx, row.id, row.name + ' · ' + row.id + ' · ' + row.scope))))
    : node('small', '', '当前企业暂无引用此插件的应用')
  return node('article', 'panel mk-plugin',
    node('span', 'mk-mark ' + (native ? '' : 'mk-npm'), icon(native ? 'apps' : 'upload')),
    node('div', 'mk-plugin-info',
      node('div', 'mk-package', node('h2', '', plugin.name), node('code', '', 'v' + plugin.version),
        node('span', 'badge ' + (plugin.managed && !plugin.installed ? 'enabled' :
          !plugin.available ? 'disabled' : granted ? 'enabled' : 'waiting'), status),
        plugin.locked ? node('span', 'mk-locked', '版本已锁定') : null,
        plugin.installed && plugin.offers.length ? node('span', 'mk-upgrade', '可升级至 v' + plugin.offers[0].version) : null),
      node('small', '', source + ' · ' + plugin.id),
      node('p', 'mk-description', plugin.summary), tags, details),
    node('div', 'mk-operation', plugin.managed ? extensionActions(ctx, plugin, affected, action) : action,
      plugin.installed && !plugin.available ? node('small', 'mk-warning', '请联系宿主恢复制品或更换版本') :
        !plugin.available && !plugin.managed ? node('small', '', '需由服务端接入') : null))
}

export function plugins(ctx) {
  const { plugins, installed, grants } = ctx.state.studio
  const usage = new Map(plugins.map(item => [item.id, []]))
  for (const app of installed) {
    // Draft edits can remove a dependency that is still active in production.
    const ids = steps => new Set(steps.map(step => step.plugin ?? step.lookup).filter(Boolean))
    const draft = ids(app.steps)
    const release = ids(app.publishedSteps ?? [])
    const canary = ids(app.canary?.steps ?? [])
    for (const id of new Set([...draft, ...release, ...canary])) {
      const stable = app.published && release.has(id)
      const trial = app.canary?.current && canary.has(id)
      const published = stable || Boolean(trial)
      const scope = trial ? (stable ? '正式和灰度' : '灰度') : stable ? '已发布' : draft.has(id) ? '草稿' : '未生效版本'
      usage.get(id)?.push({ id: app.id, name: app.name, published, scope })
    }
  }
  const filters = {
    all: () => true,
    granted: item => grants.includes(item.id),
    pending: item => item.available && !grants.includes(item.id),
    managed: item => item.managed,
    updates: item => item.installed && item.offers.length,
    offline: item => !item.available && !item.managed,
  }
  return listing(ctx, {
    tabs: [['all', '全部'], ['managed', '受信目录'], ['updates', '可升级'], ['granted', '已批准'],
      ['pending', '待批准'], ['offline', '未接入']]
      .map(([key, label]) => [key, label, plugins.filter(filters[key]).length]),
    placeholder: '搜索插件、版本、工具或应用',
    layout: 'mk-list',
    render(view, term) {
      const rank = entry => entry.managed ? 2 : Number(entry.available)
      return plugins.toSorted((a, b) => rank(b) - rank(a)).flatMap(plugin => {
        const affected = usage.get(plugin.id)
        const tags = [plugin.id, plugin.name, plugin.version, plugin.summary, ...plugin.tools,
          ...(plugin.offers ?? []).flatMap(row => [row.version, ...row.tools]),
          ...affected.flatMap(row => [row.id, row.name])]
        if (!filters[view](plugin) || !tags.join(' ').toLowerCase().includes(term)) return []
        return [pluginCard(ctx, plugin, affected)]
      })
    },
  })
}
