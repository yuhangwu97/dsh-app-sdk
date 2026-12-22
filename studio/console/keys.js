const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
const stamp = value => date.format(Date.parse(value))
const status = row => row.revokedAt ? '已撤销' : Date.parse(row.expiresAt) <= Date.now() ? '已过期' : '有效'

export function keys({ state, admin, node, button, field, textInput, table, manageKey, refresh, demo }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  if (!admin() || !state.apiKeys) return box('panel empty', '仅已启用 API Key 的企业管理员可访问。')
  const apps = state.studio.installed.filter(item => item.published &&
    state.apps.some(app => app.id === item.id && app.enabled))
  const people = state.members.filter(m => m.active && m.role === 'member')
  const describe = row => row.name + ' · ' + row.id
  const tenant = state.tenant
  const root = box('key-space')
  const choose = (items, label) => {
    const input = node('select', '')
    for (const row of items) input.add(new Option(label(row), row.id))
    input.required = true
    return input
  }
  function show(receipt, dialog) {
    const value = node('input', '')
    value.type = 'password'
    value.autocomplete = 'off'
    value.value = receipt.secret
    value.readOnly = true
    const toggle = button('显示并选中', () => {
      const reveal = value.type === 'password'
      value.type = reveal ? 'text' : 'password'
      toggle.textContent = reveal ? '隐藏' : '显示并选中'
      if (reveal) { value.focus(); value.select() }
    }, 'compact')
    dialog.oncancel = event => event.preventDefault()
    const done = button('已保存，关闭', () => {
      value.value = ''
      dialog.close()
      refresh()
    }, 'primary')
    dialog.replaceChildren(box('sheet', node('h2', '', '请立即保存 API Key'),
      box('detail', '关闭后无法再次查看。请存入服务端密钥管理系统，切勿放入浏览器代码或提交到仓库。',
        hint('Key ID · ' + receipt.id)),
      field('访问密钥', value), box('actions', toggle, done)))
    done.focus()
  }
  function open(row, revoke = false) {
    const dialog = node('dialog', 'key-dialog')
    const title = revoke ? '撤销 API Key' : row ? '轮换 API Key' : '创建 API Key'
    dialog.setAttribute('aria-label', title)
    const error = node('p', 'key-error')
    error.role = 'alert'
    const cancel = button('取消', () => dialog.close())
    const submit = node('button', revoke ? 'key-danger' : 'primary', revoke ? '确认撤销' : row ? '确认轮换' : '创建密钥')
    const name = textInput()
    name.maxLength = 64
    name.pattern = '.*\\S.*'
    name.placeholder = '例如 工单系统 · 生产环境'
    const app = choose(apps, describe)
    const user = choose(people, describe)
    const ttl = choose([1, 7, 30, 90, 180, 365].map(id => ({ id })), row => row.id + ' 天')
    ttl.value = '30'
    const fields = row ? [box('detail', node('strong', '', row.name), hint(row.id),
      revoke ? '撤销后此密钥永久失效，使用它的服务将无法继续调用。'
        : '确认后旧密钥立即失效。需要平滑切换时，请先创建另一把密钥。')] :
      [field('密钥名称', name), field('已发布应用', app), field('执行成员', user,
        demo ? '本机演示仅授权成员 yan 运行应用。' : '实际调用时仍会核对成员的应用权限。')]
    if (!revoke) fields.push(field('有效期', ttl))
    const form = node('form', 'sheet', node('h2', '', title), ...fields, error, box('actions', cancel, submit))
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled) return
      const days = Number(ttl.value)
      const command = revoke ? { type: 'keyRevoke', id: row.id }
        : row ? { type: 'keyRotate', id: row.id, days }
        : { type: 'keyCreate', name: name.value, app: app.value, user: user.value, days }
      submit.disabled = cancel.disabled = true
      dialog.oncancel = event => event.preventDefault()
      error.textContent = ''
      try {
        const receipt = await manageKey(command)
        if (!dialog.isConnected) return
        if (receipt.secret) show(receipt, dialog)
        else { dialog.close(); refresh() }
      } catch (e) {
        error.textContent = e.message + ' 请先刷新并核对密钥列表，若未收到新密钥请轮换。'
        cancel.disabled = false
        dialog.oncancel = null
      }
    }
    dialog.append(form)
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }
  const filter = node('input', '')
  filter.type = 'search'
  filter.placeholder = '按名称、ID、应用或成员搜索'
  filter.setAttribute('aria-label', filter.placeholder)
  const create = button('创建 API Key', () => open(), 'primary', 'plus')
  const reason = state.policy.paused ? '企业已暂停，仍可撤销密钥。'
    : !apps.length ? '请先到 Agent 编排发布一个已启用的应用。'
    : !people.length ? '请先在成员与权限中添加一位有效的普通成员。' : ''
  create.disabled = !!reason
  const results = box('')
  function draw() {
    const needle = filter.value.trim().toLowerCase()
    const rows = []
    for (const row of state.apiKeys) {
      const who = state.members.find(m => m.id === row.user)?.name ?? row.user
      const app = state.apps.find(a => a.id === row.app)?.name ?? row.app
      if (![row.name, row.id, row.user, row.app, who, app].some(s => s.toLowerCase().includes(needle))) continue
      const actions = box('key-buttons')
      const current = status(row)
      if (current === '有效') {
        const rotate = button('轮换', () => open(row), 'compact')
        rotate.disabled = state.policy.paused || !apps.some(a => a.id === row.app)
        actions.append(rotate, button('撤销', () => open(row, true), 'compact key-danger'))
      }
      rows.push([
        box('', node('strong', '', row.name), node('small', 'key-id', row.id)),
        box('', app, hint(row.app)), box('', who, hint(row.user)),
        box('', stamp(row.revokedAt ?? row.expiresAt), hint('签发于 ' + stamp(row.issuedAt))),
        node('span', 'badge ' + (current === '有效' ? 'enabled' : 'disabled'), current),
        actions.childElementCount ? actions : '—',
      ])
    }
    results.replaceChildren(state.apiKeys.length
      ? table(['名称 / Key ID', '应用', '执行成员', '到期或撤销时间', '状态', '操作'], rows)
      : box('empty', '还没有密钥。每把密钥只允许一位成员调用一个已发布应用。'))
  }
  filter.oninput = draw
  const api = node('section', 'panel key-guide', node('h2', '', '后端接入'),
    node('p', '', '在服务端发送以下请求。每次调用使用新的 requestId，密钥只放在 Authorization 请求头中。'),
    node('pre', '', 'POST ' + (state.publishOrigin || '<员工服务地址>') + '/api/apps/' + (apps[0]?.id || '<应用ID>') + '/run\n' +
      'Authorization: Bearer <API_KEY>\nX-Console-Tenant: ' + tenant + '\nContent-Type: application/json\n\n' +
      JSON.stringify({ requestId: 'job-001', input: '整理本次会议的待办事项' })))
  root.append(box('panel', box('key-tools', node('h2', '', '应用密钥 · ' + state.apiKeys.length), filter, create),
    reason ? box('key-message', reason) : undefined, results), api)
  draw()
  return root
}
