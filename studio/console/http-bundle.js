import { authFields } from './http-auth.js'

export function targetIds(plan) {
  const after = plan?.review?.after
  return !after ? [] : [...new Set([after, ...(after.next ?? [])].flatMap(s =>
    s.compensate ? [s.app, s.compensate.app] : [s.app]))]
}

export function pendingActions(state, owner, plan) {
  return targetIds(plan).flatMap(id => {
    const row = state.connectorVault.find(r => r.id === id)
    return row?.draft?.config.flowOwner === owner && !row.live && !row.previous ? [row] : []
  })
}

export function writeApplication(config, app) {
  const step = config.plan.request
  const fields = new Map()
  for (const p of step.params) if (p.from === 'input') fields.set(p.value, {
    name: p.value, type: p.type, required: p.required || !!fields.get(p.value)?.required,
  })
  return { app, connector: config.id, name: config.name, method: step.method,
    fields: [...fields.values()], outputs: step.outputs.map(o => o.alias), plan: config.plan,
    ...(config.flowOwner && { flowOwner: config.flowOwner }) }
}

// Reuse the regular authentication picker. Group only identical declarations on the
// same service. The selected DSH grant must independently cover every child id.
export function actionCredentials({ node, field, button, state, drafts }) {
  const demo = state.connectorHosts.includes('https://example.invalid')
  const groups = new Map()
  const panel = node('div', 'cx-systems')
  for (const row of drafts) {
    const grants = (state.connectorSources ?? []).filter(g => g.baseURL === row.baseURL &&
      g.connectors.includes(row.id)).map(g => g.alias)
    const key = JSON.stringify([row.baseURL, row.auth.selection ?? row.id, grants])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const controls = [...groups.values()].map(rows => {
    const first = rows[0]
    const id = Object.assign(node('input'), { value: first.id })
    const base = Object.assign(node('input'), { value: first.baseURL })
    const grants = (state.connectorSources ?? []).filter(g => rows.every(r => g.connectors.includes(r.id)))
    const auth = authFields({ node, field, button, base, id, http: true, demo, grants, issuers: state.connectorIssuers })
    auth.applyRecommendation(first.auth.selection)
    const section = node('section', 'cx-live-fields',
      node('h3', '', '流程专用操作 · ' + rows.map(r => r.name).join('、')),
      node('small', '', first.baseURL + ' · ' + first.auth.label + (rows.length > 1 ? ' · 所选操作共用此凭据' : '')),
      node('small', '', '查回路径中的 {userId} 使用本次操作的员工身份。'),
      ...rows.map(r => node('code', '', r.method + ' ' + r.plan.request.path + ' · ' + r.id)),
      ...[...new Set(rows.map(r => r.plan.receiptPath))].map(p => node('code', '', '查回 · GET ' + p)),
      auth.fields)
    panel.append(section)
    return { rows, section, auth }
  })
  function sync(plan) {
    const ids = targetIds(plan)
    for (const c of controls) c.section.hidden = !c.rows.some(r => ids.includes(r.app))
    panel.hidden = controls.every(c => c.section.hidden)
  }
  function complete(action) {
    const ids = targetIds(action.config.plan)
    const actions = controls.flatMap(({ rows, auth }) => {
      const used = rows.filter(row => ids.includes(row.app))
      if (!used.length) return []
      let info
      try { info = auth.read() } catch (err) { throw Error(used[0].name + ' · ' + err.message) }
      return used.map(({ id, name, plan, baseURL }) => ({
        config: { kind: 'openapi', id, name, apps: [id], access: action.config.access,
          flowOwner: action.id, plan, baseURL, ...info.metadata },
        ...(info.token && { token: info.token }),
      }))
    })
    if (actions.length) action.actions = actions
    return action
  }
  return { panel, sync, complete }
}

export function sandboxReport({ node, button, designConnector, apps, read, snapshot }) {
  const hint = text => node('small', '', text)
  const log = node('div', 'cx-sim-output')
  log.setAttribute('role', 'status')
  const run = button('重新演练', execute, 'compact')
  const simulated = node('div', 'cx-sim-paths')
  const choices = new Map()
  const defaults = ['data', 'data.records', 'data.items', 'data.rows', 'items', 'records', 'rows', 'result', 'payload']
  const stepsOf = plan => [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
  function readSettings(plan) {
    const steps = stepsOf(plan)
    simulated.replaceChildren(...steps.map((step, i) => {
      const key = [i, step.service, step.path, step.responsePath].join(':')
      const select = node('select', '', new Option('原层级 · ' + (step.responsePath || '根节点'), step.responsePath),
        ...defaults.filter(p => p !== step.responsePath).map(p => new Option(p, p)))
      select.value = choices.get(key) ?? step.responsePath
      select.onchange = () => { choices.set(key, select.value); execute() }
      return node('label', '', '第 ' + (i + 1) + ' 步', select)
    }))
  }
  const panel = node('section', 'cx-sim',
    node('div', 'cx-header', node('strong', '', '流程沙箱 · 合成数据'), run),
    hint('按当前结构合成查询结果，演练两条写入、查回与补偿。全程不调用真实接口，不读取凭据。'),
    node('details', '', node('summary', '', '模拟 GET 响应层级变更'),
      hint('切换模拟层级可在副本中自动修复并复验。此处不修改草稿、自动适配设置或线上版本。'), simulated), log)
  let generation = 0
  function invalidate(enabled) {
    generation++
    panel.hidden = !enabled
    if (enabled) readSettings(snapshot())
    run.disabled = false
    log.replaceChildren(hint('配置已变化，请重新演练。'))
  }
  async function execute() {
    const seq = ++generation
    run.disabled = true
    try {
      const plan = read()
      const ids = targetIds(plan)
      if (!ids.length) throw Error('请先配置审批通过后的写入操作。')
      const actions = ids.map(app => {
        const found = apps.find(a => a.app === app)
        if (!found?.plan) throw Error('请核对操作 ' + app + ' 的配置版本。')
        return { app, plan: found.plan }
      })
      log.replaceChildren(hint('正在演练回执丢失和末笔失败…'))
      const readEnvelopes = [...simulated.querySelectorAll('select')].map(s => s.value)
      const result = await designConnector({ method: 'httpSandbox', plan, actions, readEnvelopes })
      if (generation !== seq) return
      if (!result?.ok || !result.sandbox) throw Error((result?.stage ? '阶段 ' + result.stage + ' · ' + result.app + ' · ' : '') +
        (result?.code === 'INVALID_INPUT' ? '参数或字段来源不匹配，请核对必填项和上一步输出。' :
          '请核对响应结构、企业和员工归属及原单回执。') + (result?.code ? '（' + result.code + '）' : ''))
      const names = { write: '写入', receipt: '按原号查回', compensate: '撤销' }
      const states = { completed: '成功', missing: '模拟回执丢失', failed: '模拟明确失败' }
      const reads = result.reads
      const queries = reads && node('details', reads.verified ? '' : 'cx-sim-warn',
        node('summary', '', reads.verified ? '查询 · ' + readEnvelopes.length + ' 步' +
          (reads.repairs.length ? '，已在副本修复 ' + reads.repairs.length + ' 处，复验通过' : ' · 演练通过')
          : '合成查询未覆盖主路径 · 写入单独演练，请逐节点核验'),
        ...reads.rounds.flatMap((round, i) => round.map(t => hint('第 ' + (i + 1) + ' 轮 · 步骤 ' + t.step +
          ' · ' + t.calls + ' 次 GET · ' + t.records + ' 条' + (t.responseRepair ? ' · 自动适配到 ' + t.responseRepair : '') +
          (t.failed ? ' · 需核对' : '')))))
      if (queries) queries.open = !!reads.repairs.length
      log.replaceChildren(...(queries ? [queries] : []), ...result.runs.map(report => {
        const label = report.scenario === 'receipt' ? '丢回执后续跑 · 完成 ' + report.completed + '/' + report.total :
          '末笔失败 · 成功 ' + report.completed + ' 笔，已逆序补偿 ' + report.compensated + ' 笔'
        const unhandled = report.scenario === 'failure' && report.completed > report.compensated
        return node('details', unhandled ? 'cx-sim-warn' : '', node('summary', '', label +
          (unhandled ? ' · 存在未补偿记录' : ' · 演练通过')),
          ...report.trace.map(t => hint('阶段 ' + t.stage + ' · 第 ' + t.index + ' 条 · ' +
            names[t.operation] + ' · ' + t.app + ' · ' + states[t.status])))
      }))
    } catch (err) {
      if (generation === seq) log.replaceChildren(node('small', 'error', err.message || '请重新检查配置。'))
    } finally { if (generation === seq) run.disabled = false }
  }
  return { panel, execute, invalidate }
}
