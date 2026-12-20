import { httpAssistRoutes } from './http-assist.js'
import { bindOutput, sourceIndex, streamInputs, upstreamFields } from './http-canvas.js'
import { identity } from './http-import.js'
import { safeLabel } from './http-planner.js'

const envelopes = new Set(['data', 'data.records', 'data.items', 'data.rows', 'items', 'records', 'rows', 'result', 'payload'])
const chain = plan => [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
const manual = {
  checkInput: '请核对本次查询参数、必填项和上游字段类型。',
  checkResponse: '请核对响应层级、列表标记、可见字段和归属字段。',
  checkService: '请检查服务可用性、认证配置和限流策略。',
  checkLimit: '请核对循环范围、重试次数和 24 次请求预算。',
  checkFilter: '请核对过滤条件、状态编码与上游输出。不会自动删除或放宽条件。',
}

// Correct a single unambiguous business identifier on the same dependency.
// Never change a condition, an employee input, the resource ID or an identity.
function binding(steps, index) {
  const step = steps[index]
  const matches = []
  for (const [i, p] of step.params.entries()) {
    if (p.from !== 'previous' || p.in !== 'query' || !p.required || !safeLabel(p.name) ||
        !/.+(id|code|uuid)$/i.test(p.name) || identity(p.name, step.owner)) continue
    const source = sourceIndex(p, index)
    const from = steps[source]
    if (!from || source >= index) continue
    const fields = upstreamFields([from]).filter(o => o.field === p.name && safeLabel(o.alias))
    if (fields.length !== 1 || fields[0].alias === p.value ||
        !from.outputs.some(o => o.alias === fields[0].alias && (o.transform === 'keep' || o.transform === p.type))) continue
    const field = { ...fields[0], index: source }
    matches.push({
      action: 'binding', text: 'Query.' + p.name + ' · 第 ' + (source + 1) + ' 步的 ' + p.value + ' → ' + field.alias,
      hint: '同一个上游有与参数同名的字段。请先确认业务含义和类型，空结果也可能正常。',
      apply: target => bindOutput(target, target.params[i], index, field),
    })
  }
  return matches.length === 1 ? matches[0] : undefined
}

function diagnose(steps, loops, trace, row, code) {
  const index = row.step - 1
  const step = steps[index]
  if (!step || step.method !== 'GET') return
  const { calls, records, filtered, httpStatus, skippedErrors: skipped = 0, retries = 0 } = row
  const loop = loops[index].length > 0
  const retry = step.retry ?? 0
  const choices = []
  const check = action => choices.push({ action, text: manual[action] })
  let issue, reason
  if (code === 'DENIED' || [401, 403, 404].includes(httpStatus)) {
    return { index, reason: '请核对服务授权、标识和记录归属。权限类失败必须人工处理。', choices }
  }
  if (code === 'QUOTA_EXCEEDED') {
    issue = 'budget'
    reason = '预计调用次数超出流程预算。'
    const used = trace.reduce((sum, t) => t.step === row.step ? sum : sum + t.calls, 0)
    const limit = Math.floor((24 - used) / (retry + 1))
    if (loop && limit > 0 && limit < (step.eachLimit ?? 50)) {
      choices.push({ action: 'limit', text: '循环上限 · ' + (step.eachLimit ?? '全部') + ' → 前 ' + limit + ' 条',
        hint: '按本次其他节点的调用数预留预算，超出范围的记录不会处理。请核对后续节点和审批范围。',
        apply: target => { target.eachLimit = limit } })
    }
    check('checkLimit')
  } else if (row.failure === 'response' || code === 'INVALID_OUTPUT') {
    issue = 'response'
    reason = '返回结构未通过校验。'
    if (envelopes.has(row.responseHint) && step.responsePath !== row.responseHint) {
      choices.push({ action: 'responsePath', text: '响应层级 · ' + (step.responsePath || '根节点') + ' → ' + row.responseHint,
        hint: '本次响应仅有一个候选层级通过字段和记录归属校验。更改后请重新核验。',
        apply: target => { target.responsePath = row.responseHint } })
    }
    check('checkResponse')
  } else if ((row.failure === 'http' || skipped) && [500, 502, 503].includes(httpStatus)) {
    issue = 'unavailable'
    reason = '服务返回 HTTP ' + httpStatus + (skipped ? '，已跳过 ' + skipped + ' 条。' : '，本次未完成。')
    for (let n = retry + 1; n <= 2; n++) {
      choices.push({ action: n === 1 ? 'retryOnce' : 'retryTwice', text: 'GET 重试上限 · ' + retry + ' 次 → ' + n + ' 次',
        hint: '只处理 500、502、503。每次尝试计入 24 次预算，耗尽后沿用原有异常策略。',
        apply: target => { target.retry = n } })
    }
    check('checkService')
  } else if (code === 'INVALID_INPUT' || httpStatus === 400 || httpStatus === 422 ||
      (!row.failed && calls && !records && !skipped)) {
    issue = row.failed ? 'input' : 'empty'
    reason = row.failed ? '参数或来源可能不匹配。' : '查询已执行，但没有返回记录。'
    const fix = binding(steps, index)
    if (fix) choices.push(fix)
    check('checkInput')
    if (step.when) check('checkFilter')
  } else if (row.failed || skipped) {
    issue = 'service'
    reason = '连接或服务异常，请先核对故障原因。'
    check('checkService')
  } else if (filtered && !calls) {
    issue = 'filtered'
    reason = '所有候选记录均未通过条件。'
    check('checkFilter')
  } else if (retries || row.omitted) {
    issue = retries ? 'recovered' : 'limited'
    reason = retries ? '已重试并恢复，建议保留当前策略。' : '已按配置截取部分记录。'
    check(retries ? 'checkService' : 'checkLimit')
  } else return
  // Isolate the small model projection from all local plans and response hints.
  const repair = { step: row.step, issue, httpStatus, calls, records, filtered, skipped, retries, loop, retry,
    choices: choices.map(c => c.action) }
  return { index, reason, choices, repair }
}

// Parameter changes, business limits and valid empty reads require a human.
// Never change filters, stage bindings, approvals or permissions in a trial.
export function repairRound(plan, trace, error, tried) {
  const steps = chain(plan)
  const row = error ? trace.find(t => t.failed && t.step === error.step) : trace.find(t => t.skippedErrors)
  if (!row || trace.some(t => [401, 403, 404].includes(t.httpStatus))) return
  const report = diagnose(steps, streamInputs(steps), trace, row, error?.message)
  if (!report?.repair || !['response', 'unavailable'].includes(report.repair.issue)) return
  const { index, choices, repair } = report
  const safe = choices.filter(c => !c.apply ||
    (['responsePath', 'retryOnce', 'retryTwice'].includes(c.action) &&
      !tried.some(item => item.step === row.step && item.action === c.action)))
  if (!safe.some(c => c.apply)) return
  return {
    index, reason: report.reason, choices: safe,
    repair: { ...repair, tried: [...tried], choices: safe.map(c => c.action) },
    apply(choice) {
      const step = steps[index]
      choice.apply(step)
      return choice.action === 'responsePath' ? { step: row.step, responsePath: step.responsePath } :
        { step: row.step, retry: step.retry }
    },
  }
}

// Only materialize changes the staging service already verified. Keep the
// alias and original field pin stable across later spelling changes.
export function verifiedPlan(plan, edits) {
  const copy = structuredClone(plan)
  const steps = chain(copy)
  for (const { step, responsePath, fields } of edits) {
    const target = steps[step - 1]
    if (target?.method !== 'GET') throw Error('INVALID_OUTPUT')
    if (responsePath !== undefined) {
      if (!envelopes.has(responsePath) || !envelopes.has(target.responsePath)) throw Error('INVALID_OUTPUT')
      target.responsePath = responsePath
    }
    for (const { alias, from, to, type } of fields ?? []) {
      const output = target.outputs.find(o => o.alias === alias)
      if (!output || output.field !== from || from === to || (output.contract && output.contract.type !== type))
        throw Error('INVALID_OUTPUT')
      output.contract ??= { original: from, type }
      output.field = to
    }
  }
  return copy
}

// A stable pair of traces is required both before asking the model and after
// its decision. Do not silently adopt a second drift discovered in between.
export function stableContract({ ok, rounds, count }, baseline) {
  if (!ok || !count || rounds.length !== 2 || !rounds[0].length || rounds[0].length !== rounds[1].length ||
      (baseline && (baseline.count !== count || baseline.rounds[1].length !== rounds[1].length))) return false
  const strict = baseline?.rounds[1] ?? rounds[1]
  return rounds.every((trace, round) => trace.every((t, i) => {
    const ref = strict[i]
    return t.calls && t.records && !t.failed && !t.failure && !t.alternate && !t.responseDrift &&
      !t.omitted && !t.skippedErrors && t.step === ref.step && t.records === ref.records &&
      t.filtered === ref.filtered && ((!round && !baseline) || (!t.responseRepair && !t.fieldRepairs))
  }))
}

export function contractReview(plan, { repairs, rounds }) {
  const steps = chain(plan)
  // Never send field names, aliases, paths, business values or credentials.
  const nodes = repairs.map(({ step, responsePath, fields = [] }) => {
    const target = steps[step - 1]
    const { records, filtered = 0 } = rounds[1].find(t => t.step === step)
    const retries = Math.max(...rounds.map(trace => trace.find(t => t.step === step).retries ?? 0))
    return { step, records, filtered, retries, envelope: !!responsePath,
      fields: fields.map(({ alias, from, to, type }) => ({
        type, pinned: !!target.outputs.find(o => o.alias === alias)?.contract,
        style: from.toLowerCase() === to.toLowerCase() ? 'case' : 'separator',
      })) }
  })
  return { issue: 'contract', choices: ['verifyContract', 'checkResponse'], nodes, writes: !!plan.review?.after }
}

export async function requestRepair(designConnector, { app, provider }, id, repair) {
  const result = await designConnector({ method: 'httpAssist', id, confirm: true, app, provider, repair })
  const choice = result.proposal?.choice
  if (result.requestId !== id || !Number.isInteger(choice) || !repair.choices[choice] ||
      Object.keys(result.proposal).length !== 1) throw Error('INVALID_OUTPUT')
  return { choice, usage: result.usage }
}

export function repairPanel({ node, button, field, plan, loops, trace, error, state, designConnector, busy, apply }) {
  if (!trace.length || error?.message === 'REVISION_CONFLICT') return
  const steps = chain(plan)
  const selected = error ? trace.filter(t => t.step === error.step) : trace
  const reports = selected.map(t => diagnose(steps, loops, trace, t, error?.message)).filter(Boolean)
  if (!reports.length) return
  const box = (cls, ...items) => node('div', cls, ...items)
  const hint = text => node('p', 'hint', text)
  const panel = box('cx-repair')
  const routes = state && !state.policy.paused ? httpAssistRoutes(state) : []
  for (const { index, reason, choices, repair } of reports) {
    const card = box('cx-repair-card', node('strong', '', '第 ' + (index + 1) + ' 步 · 调试诊断'), hint(reason))
    panel.append(card)
    if (!choices.length) {
      card.append(box('cx-actions', button('定位到此步骤', () => apply(structuredClone(plan), index), 'compact')))
      continue
    }
    const preview = box('cx-repair-preview')
    const actions = box('cx-actions')
    const source = node('strong')
    source.setAttribute('aria-live', 'polite')
    const option = node('select')
    option.setAttribute('aria-label', '第 ' + (index + 1) + ' 步修复建议')
    choices.forEach((c, i) => option.add(new Option(c.text, String(i))))
    function display(choice, ai = false) {
      const item = choices[choice]
      source.textContent = (ai ? 'AI 建议' : '本地建议') + (item.apply ? ' · 修改预览' : ' · 人工核对')
      option.selectedIndex = choice
      preview.replaceChildren(...(item.hint ? [hint(item.hint)] : []))
      const action = button(item.apply ? '应用到设计器' : '定位到此步骤', () => {
        if (!panel.isConnected || option.selectedIndex !== choice) return
        const candidate = structuredClone(plan)
        item.apply?.(chain(candidate)[index])
        apply(candidate, index)
      }, item.apply ? 'primary' : 'compact')
      actions.replaceChildren(action, item.apply ? hint('仅填入编辑器，保存后需重新核验。') : '')
    }
    option.onchange = () => display(option.selectedIndex)
    display(0)
    card.append(source, option, preview, actions)
    if (choices.length < 2 || !repair) continue
    if (!routes.length) {
      card.append(hint('可直接采用本地建议。启用正式模型路由后可请求 AI 辅助判断。'))
      continue
    }
    const route = node('select')
    for (const r of routes) route.add(new Option(r.label))
    const consent = Object.assign(node('input'), { type: 'checkbox' })
    const receipt = hint('')
    receipt.setAttribute('role', 'status')
    const request = button('请求 AI 修复建议', async () => {
      if (!consent.checked || !panel.isConnected || request.disabled) return
      const id = crypto.randomUUID()
      busy(true)
      receipt.classList.remove('error')
      receipt.textContent = '请求中 · ' + id
      try {
        const { choice, usage } = await requestRepair(designConnector, routes[route.selectedIndex], id, repair)
        if (!panel.isConnected) return
        display(choice, true)
        receipt.textContent = 'AI 请求号 ' + id + (usage ? ' · ' + usage.totalTokens + ' tokens' : '')
      } catch (e) {
        receipt.classList.add('error')
        receipt.textContent = (e.message === 'REVISION_CONFLICT' ? '配置已变化，请刷新后重新调试。' :
          '未获得可验证的建议，未更改草稿。请核对授权、模型额度和回执。') + ' 请求号 ' + id
      } finally {
        busy(false)
        clear()
      }
    }, 'compact')
    function clear() { consent.checked = false; request.disabled = true }
    clear()
    consent.onchange = () => { request.disabled = !consent.checked }
    route.onchange = clear
    card.append(node('details', '', node('summary', '', 'AI 辅助修复'),
      field('授权应用与模型路由', route, '只发送以下统计和选项类型，可能产生模型费用。'),
      node('pre', '', JSON.stringify({ repair }, null, 2)),
      box('cx-actions', node('label', 'cx-repair-consent', consent, '同意将这些诊断数据发送给所选模型'), request), receipt))
  }
  return panel
}
