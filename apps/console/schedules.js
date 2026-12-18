const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })
const labels = {
  scheduleCreate: '创建任务', schedulePause: '暂停', scheduleResume: '恢复',
  scheduleRun: '立即运行', scheduleRemove: '删除', scheduleResolve: '确认已核查',
  tick: '到期触发', ok: '执行成功', failed: '执行失败', unknown: '结果未知', running: '执行中',
}
const notes = {
  schedulePause: '暂停后不再触发。在途调用可能已经产生费用或外部操作。',
  scheduleResume: '恢复后由你担任负责人，按当前时间重新排期，跳过停用期间的触发。',
  scheduleRun: '使用下方成员和输入调用当前发布版本，可能产生费用。执行期间错过的轮次会跳过。',
  scheduleRemove: '将永久删除此任务和输入，保留最近的调度记录。',
  scheduleResolve: '请先按请求号核对运行记录、外部操作与费用，确认执行已结束。确认后任务保持暂停，本次结果记为未知。',
}
function cadence(rule) {
  return rule.kind === 'interval' ? '每 ' + rule.minutes + ' 分钟' : '每天 ' + rule.time + ' · ' + rule.zone
}

export function schedules({ state, admin, node, button, field, textInput, table, runLink, manageSchedule, refresh, flash, demo }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const title = text => node('h2', '', text)
  const data = state.schedules
  if (!admin() || !data) return box('panel empty', '仅开通调度的企业管理员可访问。')
  const apps = state.studio.installed.filter(item => item.published &&
    state.apps.some(app => app.id === item.id && app.enabled))
  const people = state.members.filter(m => m.active && m.role === 'member' && (!demo || m.id === 'yan'))
  const root = box('schedule-space')
  const pick = pairs => {
    const select = node('select', '')
    for (const [value, label] of pairs) select.add(new Option(label, value))
    select.required = true
    return select
  }
  const choices = items => pick(items.map(item => [item.id, item.name + ' · ' + item.id]))
  function createFields(form) {
    const name = textInput()
    name.maxLength = 64
    name.placeholder = '例如 每日工单摘要'
    const app = choices(apps)
    const user = choices(people)
    const input = node('textarea', '')
    input.rows = 3
    input.maxLength = 2000
    input.required = true
    const kind = pick([['interval', '固定间隔'], ['daily', '每天定时']])
    const minutes = textInput()
    minutes.type = 'number'
    minutes.min = '1'
    minutes.max = '10080'
    minutes.value = '60'
    const time = textInput()
    time.type = 'time'
    time.value = '09:00'
    const zone = pick([['UTC+08:00', '北京时间 (UTC+08:00)'], ['UTC', 'UTC']])
    const details = box('')
    kind.onchange = () => details.replaceChildren(...(kind.value === 'interval'
      ? [field('间隔分钟数', minutes, '范围为 1 到 10080 分钟。首次触发在一个间隔后。')]
      : [field('执行时间', time), field('时区', zone)]))
    kind.onchange()
    form.append(field('任务名称', name), field('已发布应用', app), field('执行成员', user,
      demo ? '本机演示仅授权成员 yan。' : '请选有该应用执行权限的普通成员。'),
    field('固定输入', input, '将保存到服务端，租户管理员可查看。请勿填写密钥或敏感信息。'),
    field('执行频率', kind), details, hint('启用后会自动调用最新发布的应用，可能产生费用。'))
    return () => ({ name: name.value, user: user.value, app: app.value, input: input.value,
      rule: kind.value === 'interval' ? { kind: 'interval', minutes: Number(minutes.value) }
        : { kind: 'daily', time: time.value, zone: zone.value } })
  }
  function open(type, row) {
    const dialog = node('dialog', 'schedule-dialog')
    const heading = type ? labels[type] : '任务详情'
    dialog.setAttribute('aria-label', heading)
    const form = node('form', 'sheet', title(heading))
    const cancel = button(type ? '取消' : '关闭', () => dialog.close())
    const actions = box('actions', cancel)
    if (row) {
      form.append(box('detail', node('strong', '', row.name), hint(row.id), cadence(row.rule),
        '应用 ' + row.app + ' · 成员 ' + row.user + ' · 负责人 ' + row.owner,
        node('pre', '', row.input), row.last ? hint('最近请求 ' + row.last.requestId) : undefined))
      if (type) form.append(node('p', '', notes[type]))
    }
    if (type) {
      const fields = row ? () => type === 'scheduleResolve'
        ? { id: row.id, requestId: row.last.requestId } : { id: row.id } : createFields(form)
      const issue = node('p', 'schedule-error')
      issue.role = 'alert'
      const submit = node('button', type === 'scheduleRemove' ? 'schedule-danger' : 'primary',
        row ? labels[type] : '创建并启用')
      actions.append(submit)
      form.append(issue)
      form.onsubmit = async event => {
        event.preventDefault()
        if (submit.disabled) return
        submit.disabled = cancel.disabled = true
        dialog.oncancel = e => e.preventDefault()
        try {
          const receipt = await manageSchedule({ type, scheduleVersion: data.version, ...fields() })
          if (!dialog.isConnected) return
          dialog.close()
          await refresh()
          if (receipt.last?.status === 'failed') flash('执行失败，任务已暂停。请按请求号核查。', true)
        } catch (error) {
          cancel.disabled = false
          dialog.oncancel = null
          issue.textContent = error.message + ' 请关闭并刷新任务列表，核对结果后再操作。'
        }
      }
    }
    form.append(actions)
    dialog.append(form)
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }

  const reason = state.policy.paused ? '企业已暂停，仍可暂停和删除任务。'
    : data.jobs.length >= 64 ? '已达到 64 个任务的上限。'
    : !apps.length ? '先在 Agent 编排中发布一个已启用的应用。'
    : !people.length ? '请先添加已启用的普通成员。' : ''
  const create = button('创建任务', () => open('scheduleCreate'), 'primary', 'plus')
  create.disabled = !!reason
  const search = node('input', '')
  search.type = 'search'
  search.placeholder = '搜索任务、应用或成员'
  search.setAttribute('aria-label', search.placeholder)
  const results = box('')
  function draw() {
    const term = search.value.trim().toLowerCase()
    const rows = []
    for (const row of data.jobs) {
      const app = state.apps.find(a => a.id === row.app)?.name ?? row.app
      const user = state.members.find(m => m.id === row.user)?.name ?? row.user
      if (![row.id, row.name, row.app, app, row.user, user].some(v => v.toLowerCase().includes(term))) continue
      const last = row.last
      const busy = last?.status === 'running'
      const disabled = state.policy.paused || !apps.some(a => a.id === row.app) || !people.some(m => m.id === row.user)
      const actions = box('schedule-actions')
      function add(type, lock = false) {
        const action = button(labels[type], () => open(type, row),
          type === 'scheduleRemove' ? 'compact schedule-danger' : 'compact')
        action.disabled = lock
        actions.append(action)
      }
      if (row.needsReview) add('scheduleResolve')
      else if (row.enabled) add('scheduleRun', busy || disabled)
      if (row.enabled) add('schedulePause')
      else if (!busy) add('scheduleResume', disabled)
      if (!busy) add('scheduleRemove')
      rows.push([
        box('', button(row.name, () => open(null, row), 'link'), hint(cadence(row.rule))),
        box('', app, hint(user + ' · ' + row.user)),
        box('', node('span', 'badge ' + (row.needsReview ? 'pending' : row.enabled ? '' : 'disabled'),
          row.needsReview ? '待核查' : row.enabled ? '已启用' : '已暂停'),
        row.enabled && !busy ? hint(date.format(row.nextAt)) : undefined),
        last ? box('', row.needsReview ? '结果待核查' : last.approvalId ? '已提交审批' : labels[last.status],
          hint(date.format(last.startedAt) + (last.code ? ' · ' + last.code : last.revision ? ' · v' + last.revision : ''))) : '尚未执行',
        actions,
      ])
    }
    results.replaceChildren(data.jobs.length
      ? table(['任务与频率', '应用 / 成员', '状态与下次执行', '最近执行', '操作'], rows)
      : box('empty', '还没有定时任务。创建后可在这里查看下一次执行时间和最近结果。'))
  }
  search.oninput = draw
  draw()
  const history = box('')
  let count = 10
  const more = button('查看更多', () => { count += 20; drawHistory() }, 'compact')
  function drawHistory() {
    more.hidden = count >= data.events.length
    history.replaceChildren(table(['时间', '任务', '操作人', '事件', '请求号'], data.events.slice(0, count).map(event =>
      [date.format(event.at), box('', event.name, hint(event.app + ' · ' + event.user)), event.actor ?? '系统',
        labels[event.action] + (event.code ? ' · ' + event.code : ''), event.requestId ? runLink(event.app, event.requestId) : '—'])))
  }
  drawHistory()
  root.append(box('panel', box('schedule-tools', title('任务 · ' + data.jobs.length), search,
    button('刷新', () => refresh(), 'compact'), create),
  box('schedule-help', reason || '点击任务名查看固定输入。下次执行和历史记录使用本地时区 ' + date.resolvedOptions().timeZone + '。'),
  results), box('panel', box('schedule-tools', title('调度记录'), hint('最近 200 条'), more), history))
  return root
}
