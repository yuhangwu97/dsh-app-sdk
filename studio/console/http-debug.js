import { parents, streamInputs } from './http-canvas.js'
import { afterSummary, probeFields } from './connector-review.js'
import { httpAssistRoutes } from './http-assist.js'
import { repairPanel, repairRound, requestRepair } from './http-repair.js'

const failureText = code => ({
  DENIED: '请检查成员权限和记录归属。', INVALID_INPUT: '请检查参数类型和必填项。',
  INVALID_OUTPUT: '请检查响应层级、归属字段和输出类型。', REVISION_CONFLICT: '配置已更新，请刷新后重新选择草稿。',
  QUOTA_EXCEEDED: '调用或记录数量超限，请缩小查询范围。',
})[code] || '请核对连接、认证及上游服务状态。'

// For the preview only. The server derives the dependency closure from the saved draft.
export function openHttpDebug({ row, member, node, button, field, showDialog, manageConnector, verify, edit,
  state, designConnector, editPlan }) {
  const config = row.draft.config
  const plan = config.plan
  if (plan.request.method !== 'GET') return
  const steps = [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
  const loops = streamInputs(steps)
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('p', 'hint', text)
  const dialog = node('dialog', 'cx-designer cx-debug')
  dialog.setAttribute('aria-label', '逐节点调试')
  const close = button('关闭', () => dialog.close(), 'compact')
  const user = node('input')
  user.value = member?.id ?? ''
  const fields = box('cx-debug-fields')
  const routes = box('cx-debug-routes')
  const status = hint('')
  status.setAttribute('role', 'status')
  const results = box('cx-debug-results')
  const repairs = box('')
  const inputs = new Map()
  let index = 0, selected, read, busy = false, stopped = false
  const buttons = steps.map((step, i) => button('第 ' + (i + 1) + ' 步', () => select(i), 'compact'))
  const prev = button('上一步', () => select(index - 1), 'compact')
  const next = button('下一步', () => select(index + 1), 'compact')
  const run = button('调试所选节点', execute, 'primary')
  const modify = button('编辑此节点', () => { dialog.close(); edit(index) })
  const full = button('核验完整流程', () => { dialog.close(); verify() })
  const automatic = button('自动调试全流程', () => select(steps.length - 1, true), 'compact')
  const stop = button('停止后续轮次', () => {
    stopped = true
    stop.disabled = true
    status.textContent = '等待已发出的请求结束，不再发起下一次调用。'
  }, 'compact')
  stop.hidden = true
  const rounds = node('select')
  for (const n of [2, 3, 4]) rounds.add(new Option('最多 ' + n + ' 轮', String(n)))
  rounds.value = '3'
  const models = state && !state.policy.paused ? httpAssistRoutes(state) : []
  const route = node('select')
  route.add(new Option('本地规则 · 不调用模型'))
  for (const model of models) route.add(new Option('AI · ' + model.label))
  const consent = Object.assign(node('input'), { type: 'checkbox' })
  const start = button('开始调试与复验', runTrials, 'primary')
  const estimate = hint('')
  const history = box('cx-trial-history')
  const settings = box('cx-repair-card', node('strong', '', '多轮只读调试'),
    box('cx-debug-form', field('调试轮次', rounds), field('修复方式', route)),
    hint('每轮按依赖逐节点执行。仅在副本中调整唯一通过校验的响应层级和 GET 重试次数。遇到权限、参数或业务范围问题会暂停。'),
    estimate, box('cx-actions', node('label', 'cx-repair-consent', consent, '同意本次调试范围与用量'), start))
  function limits() {
    const max = Number(rounds.value)
    const model = models[route.selectedIndex - 1]
    const rates = model && state.models.providers.find(p => p.id === model.provider)?.rates
    estimate.textContent = '最多 ' + max * 24 + ' 次业务 GET，含重试。' + (model ?
      '仅发送步骤编号、异常类别、状态码、计数和候选及已尝试的动作，最多调用模型 ' + (max - 1) + ' 次，按实际用量计费。' +
      (rates ? '每百万 tokens 输入 ¥' + rates.inputPerMillion + '，输出 ¥' + rates.outputPerMillion + '。' : '') :
      models.length ? '不发送数据给模型。' : '配置并授权正式模型后可选用 AI。')
    consent.checked = false
    start.disabled = true
  }
  consent.onchange = () => { start.disabled = !consent.checked }
  const manual = box('cx-header', box('cx-actions', prev, next), run)
  const controls = node('fieldset', 'cx-live-controls',
    box('cx-actions', ...buttons, automatic), routes, box('cx-debug-form', field('核验成员 ID', user), fields),
    manual, settings, status, history, results, repairs,
    box('cx-actions', modify, full))
  const reset = () => {
    status.classList.remove('error')
    status.textContent = ''
    results.replaceChildren()
    repairs.replaceChildren()
    history.replaceChildren()
    full.disabled = false
    limits()
  }
  controls.addEventListener('input', e => {
    if (e.target !== consent && !repairs.contains(e.target)) reset()
  })
  function lock(value) { busy = controls.disabled = close.disabled = value }
  function diagnose(trace, error) {
    if (!editPlan) return
    const panel = repairPanel({ node, button, field, plan, loops, trace, error, state, designConnector, busy: lock,
      apply(candidate, step) {
        if (busy || !dialog.open) return
        dialog.close()
        editPlan(candidate, step, { id: row.id, user: user.value.trim(), input: read(), debugStep: index + 1 })
      },
    })
    if (panel) repairs.append(panel)
  }
  function select(position, all = false) {
    if (busy || !steps[position]) return
    reset()
    index = position
    buttons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(!all && i === index)))
    automatic.setAttribute('aria-pressed', String(all))
    settings.hidden = !all
    manual.hidden = modify.hidden = all
    prev.disabled = !index
    next.disabled = index === steps.length - 1
    const needed = new Set([index])
    for (const i of needed) for (const parent of parents(steps[i], i)) needed.add(parent)
    selected = steps.flatMap((step, i) => needed.has(i) ? [{ step, i }] : [])
    routes.replaceChildren(...selected.map(({ step, i }) => {
      const target = step.service ? config.services.find(s => s.id === step.service) : config
      const deps = parents(step, i).map(n => n + 1)
      const info = [deps.length ? '依赖步骤 ' + deps.join('、') : '独立起点',
        '输出 ' + step.outputs.map(o => o.alias).join('、')]
      if (loops[i].length) info.push('逐条处理' + (step.eachLimit ? '前 ' + step.eachLimit + ' 条' : ''))
      if (step.when) {
        const rules = [step.when, ...(step.when.extra ?? [])]
        info.push((rules.length > 1 ? (step.when.mode === 'any' ? '任一' : '全部') : '') +
          '条件匹配后请求，不匹配则' + (step.when.otherwise ? '走备用路径 ' + step.when.otherwise : '过滤'))
      }
      if (step.retry) info.push('500、502、503 最多重试 ' + step.retry + ' 次')
      if (step.onError === 'skip') info.push('仅 500、502、503 跳过该条')
      return box('cx-debug-route', node('strong', '', '第 ' + (i + 1) + ' 步' + (i === index ? ' · 目标' : '')),
        node('code', '', 'GET ' + target.baseURL + step.path),
        hint(info.join(' · ')))
    }))
    fields.replaceChildren()
    read = probeFields({ steps: selected.slice(0, -1).map(s => s.step), request: steps[index] }, fields, {
      node, field(label, el) {
        const key = label.replace(/ \*$/, '')
        el.value = inputs.get(key) ?? ''
        el.oninput = () => inputs.set(key, el.value)
        return field(label, el)
      },
    })
  }
  function showTrace(trace, container = results) {
    container.replaceChildren(...selected.map(({ i }) => {
      const t = trace.find(item => item.step === i + 1)
      return box('cx-debug-report' + (t?.failed ? ' error' : ''),
        node('strong', '', '第 ' + (i + 1) + ' 步'),
        node('span', '', !t ? '未执行' : (t.failed ? '失败 · ' : '') +
          t.calls + ' 次调用 · ' + t.records + ' 条记录 · 过滤 ' + t.filtered + ' · 备用 ' + t.alternate +
          (t.retries ? ' · 重试 ' + t.retries + ' 次' : '') +
          (t.httpStatus ? ' · 最近异常 HTTP ' + t.httpStatus : '') +
          (t.omitted ? ' · 超出上限 ' + t.omitted + ' 条' : '') +
          (t.skippedErrors ? ' · 异常跳过 ' + t.skippedErrors + ' 条' : '')),
        node('span', '', Number.isFinite(t?.elapsedMs) ? t.elapsedMs + ' ms' : ''))
    }))
  }
  // The last node is the graph's only sink. A single probe per round exercises
  // every dependency once, including parallel reads and bounded list expansion.
  async function runTrials() {
    if (busy || settings.hidden || !consent.checked) return
    const limit = Number(rounds.value)
    const model = models[route.selectedIndex - 1]
    if (![2, 3, 4].includes(limit) || (route.selectedIndex && !model)) return
    reset()
    let input
    try { input = read() } catch (error) { status.textContent = error.message; return }
    if (!user.value.trim()) { status.textContent = '请填写获权成员 ID。'; return }
    const check = { id: row.id, input, user: user.value.trim(), debugStep: steps.length }
    const candidate = structuredClone(plan)
    const edits = [], tried = []
    let calls = 0, passed = false
    const active = () => !stopped && dialog.isConnected && dialog.open
    lock(true)
    stop.disabled = stop.hidden = stopped = false
    try {
      let reason = ''
      for (let round = 1; round <= limit && active(); round++) {
        status.textContent = '第 ' + round + ' 轮 · 正在逐节点调试…'
        let result, failure
        try {
          result = await manageConnector({ type: 'probe', ...check, trial: { revision: row.draft.revision, edits: [...edits] } })
          if (!result?.ok || result.debugStep !== steps.length || !Array.isArray(result.trace)) throw Error('INVALID_OUTPUT')
        } catch (error) {
          if (!error.trace || ['DENIED', 'REVISION_CONFLICT'].includes(error.message)) throw error
          failure = error
        }
        const trace = failure ? failure.trace : result.trace
        const reads = trace.reduce((n, t) => n + t.calls, 0)
        calls += reads
        const detail = box('cx-debug-results')
        showTrace(trace, detail)
        const issue = trace.find(t => t.failed || t.skippedErrors || !t.calls || !t.records || t.alternate)
        passed = !failure && !issue && trace.length === steps.length && result.count > 0
        const label = passed ? '通过 · 返回 ' + result.count + ' 条' :
          issue ? '第 ' + issue.step + ' 步' + (issue.failed ? '失败' : '需核对') : '未通过'
        const record = box('cx-trial-record', node('details', '',
          node('summary', '', '第 ' + round + ' 轮 · ' + reads + ' 次 GET · ' + label), detail))
        history.append(record)
        if (passed && result.reviewPreview) {
          const { label, after } = result.reviewPreview
          record.append(hint('审批预览 · ' + label + (after ? ' · ' + afterSummary(after) : '') + '（未提交）'))
        }
        if (!active() || passed) break
        const fix = repairRound(candidate, trace, failure, tried)
        if (!fix) {
          reason = failure ? failureText(failure.message) :
            '存在空结果、异常跳过或备用路径，请核对节点后继续。'
          break
        }
        if (round === limit) { reason = '已达轮次上限。' + fix.reason; break }
        let choice = fix.choices[0]
        if (model) {
          const id = crypto.randomUUID()
          const receipt = hint('AI 请求号 ' + id)
          record.append(receipt)
          status.textContent = '第 ' + round + ' 轮 · 正在请求 AI 诊断…'
          try {
            const answer = await requestRepair(designConnector, model, id, fix.repair)
            choice = fix.choices[answer.choice]
            receipt.textContent += answer.usage ? ' · ' + answer.usage.totalTokens + ' tokens' : ' · 未返回用量'
            if (!answer.usage) { reason = '缺少模型用量回执，请先按原请求号核对。'; break }
          } catch (error) {
            if (['LOGIN', 'DENIED', 'REVISION_CONFLICT'].includes(error.message)) throw error
            reason = '未获得有效模型建议，请按请求号核对用量。'
            break
          }
        }
        if (!active()) break
        if (!choice.apply) { reason = choice.text; break }
        edits.push(fix.apply(choice))
        tried.push({ step: fix.index + 1, action: choice.action })
        record.append(hint((model ? 'AI' : '本地') + ' · 第 ' + (fix.index + 1) + ' 步 · ' + choice.text))
      }
      if (!active()) return
      status.classList.toggle('error', !passed)
      status.textContent = (passed ? '只读节点调试通过。' : '调试已暂停。' + reason) + '共 ' + calls + ' 次 GET。'
      if (edits.length) {
        full.disabled = true
        status.textContent += '副本中有 ' + edits.length + ' 处调整，未保存。请先核对，再保存草稿并重新核验。'
        repairs.append(box('cx-actions', button(passed ? '应用修复到设计器' : '查看未通过的副本', () => {
          if (busy || !active()) return
          dialog.close()
          editPlan(candidate, edits[0].step - 1, check)
        }, passed ? 'primary' : 'compact')))
      }
    } catch (error) {
      status.classList.add('error')
      status.textContent = '调试已停止。' + failureText(error.message) + '草稿未变更。'
    } finally {
      if (stopped) status.textContent = '已停止，未保存任何修改。已发出的请求可能计费。'
      stop.hidden = true
      lock(false)
    }
  }
  async function execute() {
    if (busy) return
    reset()
    let input
    try { input = read() } catch (error) { status.textContent = error.message; return }
    if (!user.value.trim()) { status.textContent = '请填写获权成员 ID。'; return }
    lock(true)
    status.textContent = '正在调试第 ' + (index + 1) + ' 步…'
    try {
      const result = await manageConnector({ type: 'probe', id: row.id, debugStep: index + 1,
        user: user.value.trim(), input })
      if (result?.ok !== true || result.debugStep !== index + 1) throw Error('UNKNOWN')
      const trace = result.trace ?? []
      showTrace(trace)
      diagnose(trace)
      const target = trace.find(t => t.step === index + 1)
      const calls = trace.reduce((n, t) => n + t.calls, 0)
      const skipped = trace.reduce((n, t) => n + (t.skippedErrors ?? 0), 0)
      status.textContent = '共 ' + calls + ' 次调用。' + (!target ? '上游未返回记录，所选节点未执行。' :
        target.calls ? '目标节点返回 ' + target.records + ' 条记录。' : '处理范围内的记录均被过滤，未请求目标接口。')
      if (skipped) {
        status.classList.add('error')
        status.textContent += '跳过 ' + skipped + ' 条异常记录，结果不完整，无法直接发布。'
      }
      if (result.reviewPreview && index === steps.length - 1) {
        const summary = skipped ? '结果不完整，不满足提审条件' :
          result.count ? '正式运行时需员工确认提交 ' + result.count + ' 条' : '无匹配记录，无需审批'
        results.append(box('cx-debug-report', node('strong', '', '审批预览'),
          node('span', '', result.reviewPreview.label + ' · ' + summary +
            (result.reviewPreview.after ? ' · ' + afterSummary(result.reviewPreview.after) : '')), node('span', '', '未提交')))
      }
    } catch (error) {
      if (error.trace) {
        showTrace(error.trace)
        diagnose(error.trace, error)
      }
      status.classList.add('error')
      status.textContent = (error.step ? '第 ' + error.step + ' 步失败。' : '调试未完成。') +
        failureText(error.message)
    } finally { lock(false) }
  }
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  dialog.append(box('sheet', box('cx-header cx-debug-title', node('h2', '', '逐节点调试 · ' + config.name), stop, close),
    hint('每次调试会重新请求以下接口，只显示统计信息。调试不会发布或提交审批。请在完整核验时确认发布。'), controls))
  select(0)
  showDialog(dialog)
}
