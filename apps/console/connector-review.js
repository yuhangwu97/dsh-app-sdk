const states = { pending_approval: '待审批', running: '待核对', completed: '已完成', rejected: '已拒绝', failed: '已失败' }
const verbs = { approve: '批准并执行', reject: '拒绝申请', reconcile: '查询原回执' }

export function afterSummary(after) {
  const stages = [after, ...(after.next ?? [])].map(s =>
    s.app + (s.compensate ? '（补偿 ' + s.compensate.app + '）' : '（无补偿）'))
  return (after.levels ?? 1) + ' 级审批 · ' + stages.join(' → ') +
    (after.autoResume ? ' · 中断后自动恢复' : ' · 中断后人工恢复') + '。明确失败后按逆序补偿已配置的操作。'
}

function inputFields(plan) {
  const fields = new Map()
  for (const step of [...(plan.steps ?? [plan.before]), plan.request]) for (const p of step?.params ?? []) {
    if (p.from === 'input') fields.set(p.value, { ...p, required: p.required || !!fields.get(p.value)?.required })
  }
  return [...fields.values()]
}

export function probeFields(plan, controls, { node, field }) {
  const fields = inputFields(plan).map(p => {
    const el = node('input')
    el.placeholder = p.type + (p.required ? ' · 必填' : ' · 可选')
    if (p.type === 'integer' || p.type === 'number') {
      el.type = 'number'
      el.step = p.type === 'integer' ? '1' : 'any'
    } else if (p.type === 'boolean') el.placeholder = 'true / false'
    el.maxLength = 512
    el.required = p.required
    controls.append(field(p.value + (p.required ? ' *' : ''), el))
    return { p, el }
  })
  return () => {
    const entries = []
    for (const { p, el } of fields) {
      if (!el.checkValidity() || p.required && !el.value.trim()) throw Error('请核对输入项 ' + p.value)
      if (el.value) entries.push([p.value, el.value])
    }
    return JSON.stringify(Object.fromEntries(entries))
  }
}

export function httpReview({ state, node, button, showDialog, manageConnector, refresh, flash }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const orders = state.connectorWrites ?? []
  const pending = orders.filter(o => ['pending_approval', 'running'].includes(o.status))
  function orderDetails(row) {
    const current = state.connectorVault.find(item => item.id === row.id)?.live
    const config = current?.revision === row.revision ? current.config : null
    const operation = config?.plan?.request
    const release = state.studio.installed.find(item => item.id === row.app)
    const valid = !!operation && (release?.revision === row.release || release?.canary?.revision === row.release)
    const dialog = node('dialog', 'cx-dialog cx-order')
    const title = '业务申请 · ' + row.app
    dialog.setAttribute('aria-label', title)
    const close = button('关闭', () => dialog.close())
    const message = node('p', 'hint')
    const actions = box('actions', close)
    const confirmation = node('input')
    confirmation.type = 'checkbox'
    let busy = false
    dialog.oncancel = event => { if (busy) event.preventDefault() }
    const decide = decision => button(verbs[decision], async () => {
      if (busy) return
      if (decision === 'approve' && !confirmation.checked) {
        message.textContent = '请先确认目标和业务参数。'
        return
      }
      busy = true
      actions.querySelectorAll('button').forEach(item => { item.disabled = true })
      message.textContent = '正在处理，请勿重复操作。'
      try {
        const result = await manageConnector({ type: 'reviewWrite', runId: row.runId, decision })
        if (!result?.ok) throw Error()
        const label = states[result.status] ?? '请核对最新状态'
        dialog.close()
        await refresh()
        flash('业务申请 · ' + label, result.status === 'running')
      } catch {
        message.textContent = '未确认最终结果。请关闭并刷新申请列表，按原请求号查询。请勿重新提交业务。'
        close.disabled = false
      } finally { busy = false }
    }, decision === 'approve' ? 'primary' : '')
    const permitted = row.user !== state.actor && (!row.reviewer || row.reviewer === state.actor)
    const approve = permitted && valid && (row.status === 'pending_approval' || row.canResume)
    if (permitted && row.status === 'pending_approval') actions.append(decide('reject'))
    if (approve) actions.append(decide('approve'))
    if (permitted && valid && row.status === 'running' && !row.canResume) actions.append(decide('reconcile'))
    dialog.append(box('sheet', node('h2', '', title), node('strong', '', states[row.status]),
      box('detail', hint('申请人 · ' + row.user + '　应用版本 · v' + row.release),
        hint('请求号 · ' + row.requestId), hint('审批单 · ' + row.runId),
        hint('连接器 · ' + row.id + '　' + row.revision),
        operation && hint('目标 · ' + operation.method + ' ' + config.baseURL + operation.path),
        operation && hint('查回 · GET ' + config.plan.receiptPath),
        row.reviewer && hint('审批人 · ' + row.reviewer)),
      node('strong', '', '本次申请参数'), node('pre', '', JSON.stringify(JSON.parse(row.input), null, 2)),
      operation && node('details', '', node('summary', '', '核对请求映射与固定值'),
        ...operation.params.map(p => hint(p.in + ' · ' + p.name + ' ← ' + p.from + (p.value ? ' · ' + p.value : '')))),
      row.output && node('pre', '', JSON.stringify(JSON.parse(row.output), null, 2)),
      valid ? undefined : hint('原连接器或应用版本已变化，不能用新配置执行旧申请。'),
      approve ? node('label', 'cx-confirm', confirmation, config.baseURL === 'https://example.invalid'
        ? '我已核对参数，批准执行本机合成业务。' : '我已核对参数，批准向上述业务系统提交写请求。') : undefined,
      message, actions))
    showDialog(dialog)
  }
  function list() {
    const dialog = node('dialog', 'cx-dialog cx-order')
    dialog.setAttribute('aria-label', '写入审批与回执')
    dialog.append(box('sheet', node('h2', '', '写入审批与回执'),
      hint('待审批 ' + pending.length + ' 项 · 只向当前企业管理员开放。待核对时仅查询原回执。'),
      !orders.length ? hint('暂无申请。请先发布写入应用，待员工提交后刷新列表。') : undefined,
      ...[...pending, ...orders.filter(row => !pending.includes(row))].map(row =>
        box('cx-order-item', box('cx-name', node('strong', '', row.id + ' · ' + row.user),
          hint(new Date(row.createdAt).toLocaleString('zh-CN') + ' · ' + row.requestId)),
        button(states[row.status] + ' · 查看', () => { dialog.close(); orderDetails(row) }, 'compact'))),
      box('actions', button('关闭', () => dialog.close()), button('刷新列表', () => { dialog.close(); refresh() }))))
    showDialog(dialog)
  }
  function api(binding) {
    const config = state.connectorVault.find(r => 'connector-' + r.id === binding.plugin)?.live?.config
    const dialog = node('dialog', 'cx-dialog cx-order')
    const title = '调用 API · ' + binding.name
    dialog.setAttribute('aria-label', title)
    const content = box('sheet', node('h2', '', title),
      hint('使用获权员工会话或该应用签发的 API Key。每个业务请求生成唯一 requestId，超时按原号查回。'))
    const apps = state.studio.installed.filter(a => binding.apps.includes(a.id) && a.published &&
      a.publishedSteps?.length === 1 && a.publishedSteps[0].plugin === binding.plugin)
    if (!apps.length) content.append(hint('请先创建并发布独立应用，随后即可查看该应用的调用示例。'))
    for (const app of apps) {
      const url = (state.publishOrigin || 'https://YOUR-APP-HOST') + '/api/apps/' + app.id
      const example = Object.fromEntries(inputFields(config.plan).map(p =>
        [p.value, p.type === 'boolean' ? true : p.type === 'string' ? 'REPLACE_ME' : 1]))
      const request = (operation, body) => 'curl -X POST ' + JSON.stringify(url + '/' + operation) +
        ' -H "Authorization: Bearer $DSH_APP_TOKEN" -H "Content-Type: application/json" -H "X-Console-Tenant: ' +
        state.tenant + '" --data ' + "'" + JSON.stringify(body) + "'"
      const requestId = crypto.randomUUID()
      const after = config.plan.review?.after
      content.append(node('strong', '', app.name + ' · v' + app.revision), hint('读取表单定义'), node('pre', '', request('form', {})),
        hint(after ? '请先取得员工明确同意。' + afterSummary(after)
          : config.plan.review ? '确认提交「' + config.plan.review.label + '」后调用。审批只记录决定，不触发外部写入。' : '调用应用'),
        node('pre', '', request('run', { requestId, input: example, expectedRevision: app.revision,
          ...(config.plan.review && { confirmReview: true }), ...(after && { confirmExecution: true }) })))
      if (binding.http.method !== 'GET' || config.plan.review) content.append(
        hint(after ? '按原请求号查询。status 表示审批决定，execution.phase 为 completed 才表示全部写入成功。' : '查询审批状态和回执'),
        node('pre', '', request('status', { requestId })))
    }
    content.append(box('actions', button('关闭', () => dialog.close())))
    dialog.append(content)
    showDialog(dialog)
  }
  return { list, api, count: pending.length }
}
