// Derive the entire directory from this tenant's current authorized snapshot.
export function directory({ state, roles, admin, editMember, node, icon, button, table, badge }) {
  const { members, policy } = state
  const canEdit = admin()
  const div = (cls, ...children) => node('div', cls, ...children)
  const departments = new Map()
  const total = { active: 0, size: members.length }
  for (const member of members) {
    const name = member.department
    if (!departments.has(name)) departments.set(name, { active: 0, size: 0 })
    const group = departments.get(name)
    group.size++
    if (member.active) {
      group.active++
      total.active++
    }
  }
  const names = [...departments.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const list = div('directory-list')
  const choices = new Map()
  let selected = ''
  let page = 1
  const perPage = 20
  for (const name of ['', ...names]) {
    const { active, size } = name ? departments.get(name) : total
    const entry = button('', () => {
      choices.get(selected).setAttribute('aria-pressed', 'false')
      selected = name
      entry.setAttribute('aria-pressed', 'true')
      filter()
    }, 'directory-choice')
    entry.setAttribute('aria-pressed', String(!name))
    entry.append(icon(name ? 'members' : 'organization'),
      node('span', '', name || '全部部门'), node('small', '', active + ' / ' + size))
    list.append(entry)
    choices.set(name, entry)
  }

  function selector(label, options) {
    const field = node('select', '')
    field.setAttribute('aria-label', label)
    for (const [value, text] of Object.entries(options)) field.add(new Option(text, value))
    field.onchange = filter
    return field
  }
  const role = selector('按角色筛选', { '': '全部角色', ...roles })
  const status = selector('按成员状态筛选', { '': '全部状态', active: '已启用', inactive: '已停用' })
  const search = node('input', '')
  search.type = 'search'
  search.placeholder = '搜索姓名、成员 ID 或部门'
  search.setAttribute('aria-label', search.placeholder)
  search.oninput = filter
  const clear = button('重置', () => {
    search.value = role.value = status.value = ''
    choices.get('').click()
    list.scrollTop = list.scrollLeft = 0
  }, 'plain')
  const title = node('h2')
  const result = div('result')
  const count = node('small')
  count.setAttribute('role', 'status')
  const previous = button('上一页', () => { page--; draw() }, 'compact')
  const next = button('下一页', () => { page++; draw() }, 'compact')
  const pager = div('directory-pager', count, previous, next)
  function filter() {
    page = 1
    draw()
  }
  function draw() {
    const term = search.value.trim().toLowerCase()
    const rows = members.filter(m =>
      (!selected || m.department === selected) &&
      (!role.value || m.role === role.value) &&
      (!status.value || m.active === (status.value === 'active')) &&
      (!term || [m.name, m.id, m.department].some(v => v.toLowerCase().includes(term))))
    const pages = Math.ceil(rows.length / perPage)
    title.textContent = selected || state.tenantName || state.tenant
    count.textContent = '共 ' + rows.length + ' 人' + (pages > 1 ? ' · 第 ' + page + ' / ' + pages + ' 页' : '')
    previous.hidden = next.hidden = pages <= 1
    previous.disabled = page <= 1
    next.disabled = page >= pages
    const current = rows.slice((page - 1) * perPage, page * perPage)
    result.replaceChildren(table(['姓名', '成员 ID', '部门', '角色', '状态', '操作'], current.map(m => [
      node('strong', '', m.name), node('code', '', m.id), m.department, roles[m.role],
      badge(m.active ? 'enabled' : 'disabled'),
      canEdit ? button('编辑', () => editMember(m), 'compact') : '只读',
    ])))
  }
  draw()
  const quota = node('a', 'link', '已用席位 ' + total.active + ' / ' + policy.maxSeats, icon('next'))
  quota.href = '#tenants'
  return div('directory',
    node('section', 'panel directory-departments',
      div('section-title', node('h2', '', '部门 · ' + names.length), node('small', '', '启用 / 总数')),
      list, quota),
    node('section', 'panel',
      div('section-title', title, canEdit ? button('新增成员', () => editMember(), 'primary', 'plus') : null),
      div('directory-controls', search, role, status, clear), result, pager))
}
