const states = {
  waiting: '等待执行', running: '执行中', retry: '等待重试', done: '已完成',
  dead: '死信', review: '待核查', cancelled: '已取消', resolved: '核查完毕',
}
const stamp = time => new Date(time).toLocaleString('zh-CN', { hour12: false })
const inactive = ['done', 'cancelled', 'resolved']
export function queue({ state, admin, node, button, field, textInput, table, runLink, manageQueue, refresh, demo }) {
  const box = (cls, ...items) => node('div', cls, ...items)
  const hint = text => node('small', '', text)
  const title = text => node('h2', '', text)
  if (!admin() || !state.queue) return box('empty', '需要队列管理权限。')
  const { version, capacity, concurrency, maxAttempts, jobs, events } = state.queue
  const apps = state.studio.installed.filter(item => item.published && state.apps.some(a => a.id === item.id && a.enabled))
  const people = state.members.filter(m => m.active && m.role === 'member' && (!demo || m.id === 'yan'))
  const name = id => state.apps.find(a => a.id === id)?.name || id
  const root = box('job-center')
  const select = pairs => {
    const el = node('select')
    for (const [value, text] of pairs) el.add(new Option(text, value))
    return el
  }
  function open(type, row) {
    const dialog = node('dialog', 'job-form')
    const error = node('p', 'job-error')
    error.role = 'alert'
    const label = { enqueue: '提交任务', queueRetry: '重试死信', queueResolve: '登记核查结果', queueCancel: '取消任务' }[type]
    dialog.setAttribute('aria-label', label)
    const form = node('form', 'sheet', title(label))
    let command
    if (type === 'enqueue') {
      const id = textInput(crypto.randomUUID())
      id.maxLength = 64
      id.pattern = '[a-zA-Z0-9_\\-]{1,64}'
      const app = select(apps.map(a => [a.id, name(a.id) + ' · ' + a.id]))
      const user = select(people.map(m => [m.id, m.name + ' · ' + m.id]))
      const input = node('textarea')
      input.required = true
      input.rows = 4
      input.maxLength = 2000
      input.placeholder = '输入传给已发布应用的内容'
      const delay = textInput('0')
      Object.assign(delay, { type: 'number', min: '0', max: '604800', step: '1' })
      form.append(field('业务任务 ID', id, '相同 ID 只接受相同参数。结果未知时请保留原 ID 核查。'),
        box('job-pair', field('已发布应用', app), field('执行成员', user)),
        field('任务输入', input, '服务端加密保存，列表不展示正文。不要填写密钥。'),
        field('延迟秒数', delay, '0 表示尽快执行，最长 7 天。任务可能调用付费模型和业务工具。'))
      command = () => ({ type, id: id.value, app: app.value, user: user.value, input: input.value, delaySeconds: Number(delay.value) })
    } else {
      const reference = textInput()
      reference.pattern = '[a-zA-Z0-9_\\-]{1,64}'
      reference.maxLength = 64
      form.append(node('strong', '', name(row.app) + ' · v' + row.revision),
        node('code', '', row.requestId), node('p', '', {
          queueResolve: '请先确认原任务已停止，核对下游回执并完成必要的业务补偿。登记后清除任务输入，不再重试。',
          queueRetry: '使用原请求号重新检查授权和断点。此前已完成的步骤不会重复派发。',
          queueCancel: '取消后不再执行，已完成的外部操作不会撤回。',
        }[type]))
      if (type === 'queueResolve') form.append(field('核查工单或补偿回执编号', reference, '只记录编号，不会自动调用外部系统。'))
      command = () => ({ type, id: row.id, queueVersion: version, ...(type === 'queueResolve' && { reference: reference.value }) })
    }
    const cancel = button('返回', () => dialog.close())
    const submit = node('button', 'primary', label)
    form.append(error, box('job-actions', cancel, submit))
    dialog.append(form)
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault() }
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled) return
      submit.disabled = cancel.disabled = true
      try {
        await manageQueue(command())
        dialog.close()
        await refresh()
      } catch (e) { error.textContent = e.message }
      finally { submit.disabled = cancel.disabled = false }
    }
    dialog.showModal()
  }
  const count = statuses => jobs.filter(j => statuses.includes(j.status)).length
  const active = jobs.length - count(inactive)
  const blocked = state.policy.paused ? '企业已暂停' : !apps.length ? '请先发布一个已启用的应用'
    : !people.length ? '请先添加普通成员' : active >= capacity ? '已达到任务上限' : ''
  const create = button('提交任务', () => open('enqueue'), 'primary', 'plus')
  create.disabled = !!blocked
  const filter = select([['', '全部状态'], ...Object.entries(states)])
  filter.setAttribute('aria-label', '任务状态')
  const search = node('input')
  search.type = 'search'
  search.placeholder = '搜索任务、应用或请求号'
  search.setAttribute('aria-label', search.placeholder)
  const list = box('')
  const more = button('查看更多', () => { limit += 20; draw() }, 'compact')
  let limit = 20
  function draw() {
    const term = search.value.trim().toLowerCase()
    const rows = jobs.filter(j => (!filter.value || filter.value === j.status) &&
      [j.id, j.app, j.requestId, j.user, name(j.app)].some(v => v.toLowerCase().includes(term)))
    more.hidden = rows.length <= limit
    list.replaceChildren(jobs.length ? table(['业务任务 ID / 应用', '执行成员', '状态 / 尝试', '请求号 / 时间', '操作'],
      rows.slice(0, limit).map(row => {
        const actions = box('job-actions')
        if (['waiting', 'retry'].includes(row.status)) actions.append(button('取消', () => open('queueCancel', row), 'compact'))
        if (row.status === 'dead' && !state.policy.paused) actions.append(button('重试', () => open('queueRetry', row), 'compact'))
        if (['dead', 'review'].includes(row.status)) actions.append(button('核查', () => open('queueResolve', row), 'compact'))
        const badge = ['dead', 'review'].includes(row.status) ? 'job-bad' : row.status === 'done' ? 'enabled' : 'disabled'
        const timing = row.status === 'running' ? '租约至 ' : row.due ? '计划 ' : '更新 '
        return [box('', node('strong', '', row.id), hint(name(row.app) + ' · v' + row.revision)),
          box('', row.user, hint('提交人 ' + row.owner)),
          box('', node('span', 'badge ' + badge, states[row.status]), hint(row.attempts + ' 次' + (row.code ? ' · ' + row.code : ''))),
          box('', runLink(row.app, row.requestId), hint(timing + stamp(row.due || row.updatedAt))),
          actions.childElementCount ? actions : row.reference || (row.approvalId ? '已送审' : '—')]
      })) : box('empty', '暂无异步任务。提交后在这里查看状态和执行回执。'))
  }
  search.oninput = filter.onchange = () => { limit = 20; draw() }
  draw()
  const card = (label, value, note) => box('panel job-card', hint(label), node('b', '', String(value)), hint(note))
  root.append(box('job-stats', card('占用容量', active + ' / ' + capacity, '每个消费者并发 ' + concurrency),
    card('等待与重试', count(['waiting', 'retry']), '每轮最多尝试 ' + maxAttempts + ' 次'),
    card('执行中', count(['running']), '单次执行限时 60 秒'),
    card('需要处理', count(['dead', 'review']), '死信 ' + count(['dead']) + ' · 待核查 ' + count(['review']))),
    box('panel', box('job-tools', title('任务列表'), search, filter, button('刷新', refresh, 'compact'), create),
      blocked ? box('job-note', blocked) : undefined, list, more),
    box('panel', box('job-tools', title('状态变更'), hint('最近 20 条 · 系统自动调度与人工操作')),
      table(['时间', '任务 ID', '操作者', '状态', '错误码 / 回执'], events.slice(0, 20).map(e =>
        [stamp(e.at), e.id, e.actor || '系统', states[e.status], e.reference || e.code || '—']))))
  return root
}
