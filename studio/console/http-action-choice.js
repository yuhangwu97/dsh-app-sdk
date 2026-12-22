import { actionRequest } from './http-intent.js'

// A suggestion is never a plan. Convert validated indices back to locally
// discovered identifiers, then run the same rule confirmation as manual input.
function preview(request, apps, undo, stages) {
  if (!Array.isArray(stages) || !stages.length || stages.length > 3 ||
      stages.length !== request.names.length) throw Error('INVALID_OUTPUT')
  const selected = new Set()
  const names = []
  const inverse = []
  const writes = []
  for (const { write, compensate } of stages) {
    const item = apps[write]
    if (!Number.isInteger(write) || !item || item.method === 'DELETE' || selected.has(write) ||
        apps.some(a => a.compensate === item.app) || undo !== (compensate !== undefined)) throw Error('INVALID_OUTPUT')
    selected.add(write)
    writes.push(item.app)
    names.push(item.name)
    if (undo) {
      const rollback = apps[compensate]
      if (!Number.isInteger(compensate) || !rollback || selected.has(compensate) ||
          item.compensate !== rollback.app) throw Error('INVALID_OUTPUT')
      selected.add(compensate)
      inverse.unshift(rollback.name)
    }
  }
  // Preserve the existing approval and recovery clauses, including an explicit
  // opt-out. Do not invent policies when only an action was requested.
  const goal = request.prefix + writes.join('，再') + (undo ? '，失败时自动补偿' : '') + request.recoverySuffix
  if (goal.length > 120) throw Error('TOO_LONG')
  return { goal, names, inverse }
}

export function actionChoice({ node, field, button, goal, apps, routes, designConnector, onChoose }) {
  if (!apps.length || !goal) return null
  const request = actionRequest(goal)
  if (!request || request.warning) return null
  const panel = node('details', 'ha-model', node('summary', '', 'AI 辅助选择写入和补偿顺序'))
  const hint = text => node('small', '', text)
  if (!routes.length) {
    panel.append(hint('已在本地匹配文档。为已发布应用启用正式模型路由后，可请模型核对写入顺序。'))
    return panel
  }
  const undo = request.autoUndo || request.undoNames.length > 0
  const actions = apps.map(({ name, method, compensate }) => {
    const index = compensate ? apps.findIndex(a => a.app === compensate) : -1
    return { name, method, ...(index >= 0 && { compensate: index }) }
  })
  if (apps.length > 32 || new Set(actions.map(a => a.name.toLowerCase())).size !== apps.length) {
    panel.append(hint('请将候选操作限制在 32 项以内，使用唯一的操作名称。'))
    return panel
  }
  if (undo && !actions.some(a => a.compensate !== undefined)) {
    panel.append(hint('文档未提供可确认的写入和撤销关系，请先核对补偿接口及回执。'))
    return panel
  }
  const payload = { goal: request.clause, undo, actions }
  const route = node('select', '', ...routes.map((r, i) => new Option(r.label, String(i))))
  const consent = Object.assign(node('input'), { type: 'checkbox' })
  const status = hint('')
  status.setAttribute('role', 'status')
  const result = node('div')
  const call = button('请求 AI 核对写入顺序', async () => {
    if (call.disabled || !consent.checked) return
    call.disabled = consent.disabled = route.disabled = true
    const { app, provider } = routes[route.selectedIndex]
    const id = crypto.randomUUID()
    status.textContent = '正在核对所选操作 · ' + id
    result.replaceChildren()
    try {
      const response = await designConnector({ method: 'httpAssist', id, app, provider, confirm: true, actionChoice: payload })
      if (!panel.isConnected) return
      if (response.requestId !== id) throw Error('INVALID_OUTPUT')
      const choice = preview(request, apps, undo, response.proposal?.stages)
      status.textContent = '模型调用完成 · ' + id + (response.usage ? ' · ' + response.usage.totalTokens + ' tokens' : '')
      result.append(node('strong', '', '写入顺序 · ' + choice.names.join(' → ')),
        hint(undo ? '失败时逆序补偿 · ' + choice.inverse.join(' → ') : '未要求补偿'),
        hint('回填后会重新生成规则，请核对原需求和下方建议。'),
        node('p', '', choice.goal), button('回填建议并重新编排', () => onChoose(choice.goal), 'compact'))
    } catch (error) {
      const reason = ({
        __proto__: null,
        INVALID_INPUT: '请精简需求和操作名称，移除地址与敏感内容。',
        INVALID_OUTPUT: '建议未覆盖所有阶段或补偿关系，请逐阶段核对。',
        DENIED: '请检查管理员和模型路由授权。',
        TOO_LONG: '建议超过 120 字，请缩短需求或手动配置。',
        REVISION_CONFLICT: '版本已变更，请刷新核对。',
      })[error.message] ?? '未取得可核验的建议。'
      status.textContent = reason + ' 当前配置已保留。重试前请核对请求号 ' + id
    } finally {
      consent.checked = consent.disabled = route.disabled = false
    }
  }, 'compact')
  call.disabled = true
  consent.onchange = () => { call.disabled = !consent.checked }
  route.onchange = () => {
    consent.checked = false
    call.disabled = true
    status.textContent = ''
    result.replaceChildren()
  }
  panel.append(field('授权应用与模型路由', route, '发送前请移除业务值与个人信息。调用可能产生费用。'),
    hint('仅发送审批后的动作描述、是否补偿、操作名称、方法和已配对的补偿下标。不发送接口地址、参数、凭据或回执。'),
    node('pre', '', JSON.stringify(payload, null, 2)),
    node('label', 'ha-confirm', consent, '确认将以上内容发送给所选模型'), call, status, result)
  return panel
}
