// A cohort reuses the approved inputs of existing monitors. No credentials or
// saved test inputs need to be returned to the browser to set up a release.
export function groupDialog({ state, node, button, field, showDialog, manageConnector, refresh }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const dialog = node('dialog', 'cx-dialog cx-designer cx-stage')
  dialog.setAttribute('aria-label', '整组发布')
  const close = button('关闭', () => dialog.close(), 'compact')
  const report = box('cx-stage-report')
  report.setAttribute('role', 'status')
  const controls = node('fieldset', 'cx-live-controls')
  const rows = state.connectorReleases ?? []
  const demo = state.connectorHosts?.includes('https://example.invalid')
  const options = new Map()
  const groups = new Map()
  const eligible = rows.filter(row => {
    if (row.watch?.group) {
      groups.set(row.watch.group.id, row.watch.group.members)
      return false
    }
    return row.watch && row.owner === state.actor && !row.canary && !row.observation
  })
  let busy = false, changed = false
  dialog.oncancel = event => { if (busy) event.preventDefault() }
  dialog.addEventListener('close', () => { if (changed) refresh() })
  const show = text => report.replaceChildren(node('strong', 'error', text))
  async function submit(command) {
    if (busy || changed) return
    busy = close.disabled = controls.disabled = true
    report.replaceChildren(hint(command.type === 'stageGroup' ? '正在逐个复验，并核对历史记录…' : '正在处理整组版本…'))
    try {
      const response = await manageConnector(command)
      changed = true
      close.textContent = '关闭并刷新'
      report.replaceChildren(node('strong', response.ok ? '' : 'error', command.type === 'stopStage'
        ? '已解散发布组，所有成员均已停止监测。' : command.type === 'revertGroup'
          ? '已整组撤回，自动灰度已暂停。' : !response.ok ? '已保存监测，未通过回归的组不会放量。'
            : response.results.some(r => r.status === 'canary') ? '已整组进入灰度。' : '已保存整组监测。'))
      for (const row of response.results ?? []) {
        const history = row.history
        const reason = { NO_HISTORY: '缺少历史记录', DRAFT_EXISTS: '有未发布草稿', REGRESSION_FAILED: '历史回归失败' }[row.code]
        report.append(hint(row.id + ' · ' + (reason ?? row.code ?? (row.repairs.length ? '发现变化' : '结构未变')) +
          (history ? ' · 历史通过 ' + history.passed + '/' + history.checked : '')))
      }
    } catch (error) {
      show(error.message === 'DENIED' ? '请检查监测开启人、应用权限和测试来源。'
        : '未确认操作成功。请刷新后核对版本、授权、原单和待审批流程。')
    } finally {
      busy = close.disabled = false
      controls.disabled = changed
      report.scrollIntoView({ block: 'nearest' })
    }
  }
  const settings = (ids, watch) => {
    const number = (max, value) => Object.assign(node('input'), { type: 'number', min: 1, max, required: true, value })
    const percent = number(99, watch?.percent ?? (demo ? 50 : 10))
    const min = number(100, watch?.minSuccess ?? 3)
    const period = node('select')
    if (demo) period.add(new Option('每 10 秒 · 演示', '10000'))
    for (const [ms, title] of [[60000, '每分钟'], [300000, '每 5 分钟'], [3600000, '每小时'], [86400000, '每天']])
      period.add(new Option(title, String(ms)))
    if (watch && ![...period.options].some(opt => opt.value === String(watch.intervalMs)))
      period.add(new Option('每 ' + watch.intervalMs / 1000 + ' 秒', String(watch.intervalMs)))
    period.value = String(watch?.intervalMs ?? (demo ? 10000 : 3600000))
    const auto = Object.assign(node('input'), { type: 'checkbox', checked: !!watch?.autoCanary })
    const action = button(watch ? '重新核验并更新整组设置' : '核验并建立发布组', () => {
      const members = ids ?? [...options].filter(([, el]) => el.checked).map(([id]) => id)
      if (members.length < 2 || members.length > 6) return show('请选择 2 至 6 个独立入口。')
      if (!percent.reportValidity() || !min.reportValidity()) return
      submit({ type: 'stageGroup', members, intervalMs: Number(period.value), autoCanary: auto.checked,
        percent: Number(percent.value), minSuccess: Number(min.value) })
    }, 'primary')
    return box('cx-stage-options', field('整组检查频率', period),
      node('label', 'cx-repair-consent', auto, '整组通过回归后，自动灰度并按成功样本放量'),
      box('cx-live-form-grid', field('同组员工比例（%）', percent), field('每个入口的成功样本数', min)),
      hint('组设置将替换各自的监测周期与自动放量规则。灰度和全量观察期使用相同样本阈值。'), action)
  }
  for (const members of groups.values()) {
    const list = members.map(id => rows.find(r => r.id === id))
    const first = list[0]
    const active = first.canary ?? first.observation
    const section = box('cx-stage-sources', node('strong', '', members.join(' / ')),
      hint(first.canary ? '灰度 ' + active.percent + '%' : first.observation ? '全量观察中'
        : first.watch.autoCanary ? '持续监测 · 自动灰度' : '持续监测 · 仅检查'))
    for (const row of list) {
      const sample = row.canary ?? row.observation
      const history = row.last.history
      section.append(hint(row.id + (sample ? ' · 成功 ' + sample.successes + '/' + sample.minSuccess : '') +
        (history ? ' · 历史通过 ' + history.passed + '/' + history.checked : '') + (row.last.code ? ' · ' + row.last.code : '')))
    }
    if (first.owner === state.actor && !active) section.append(settings(members, first.watch))
    const confirm = Object.assign(node('input'), { type: 'checkbox' })
    const approve = fn => () => confirm.checked ? fn() : show('请先确认操作范围包含组内全部连接器。')
    section.append(node('label', 'cx-repair-consent', confirm, '确认撤回或停止操作作用于整组，已完成的业务写入保留'),
      box('cx-actions', active ? button(first.canary ? '撤销整组灰度' : '整组回滚到前版',
        approve(() => submit({ type: 'revertGroup', id: first.id })), 'compact cx-revoke') : null,
      button(first.observation ? '保留新版并解散组' : '停止监测并解散组',
        approve(() => submit({ type: 'stopStage', id: first.id })), 'compact')))
    controls.append(section)
  }
  if (eligible.length || !groups.size) {
    const list = box('cx-stage-options', node('strong', '', '选择 2 至 6 个在线入口'),
      hint('请先在各入口的「联调与灰度」开启持续监测，建议先关闭单独自动灰度。仅可选择本人已授权且没有进行中版本的入口。'))
    for (const row of eligible) {
      const check = Object.assign(node('input'), { type: 'checkbox' })
      options.set(row.id, check)
      list.append(node('label', 'cx-repair-consent', check,
        row.id + ' · ' + row.watch.user + (row.last.history?.status === 'passed' ? ' · 历史已通过' : ' · 待核验')))
    }
    controls.append(list)
    if (eligible.length >= 2) controls.append(settings())
  }
  dialog.append(box('sheet', box('cx-header', node('h2', '', '整组发布'), close),
    hint('复用各入口已授权的测试参数。组内所有入口同批放量，任一入口异常会触发整组撤回。待办和未核实的业务写入会阻止版本切换。'),
    controls, report))
  showDialog(dialog)
}
