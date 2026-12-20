import { parents, streamInputs } from './http-canvas.js'
import { probeFields } from './connector-review.js'
import { repairPanel } from './http-repair.js'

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
  let index = 0, selected, read, busy = false
  const buttons = steps.map((step, i) => button('第 ' + (i + 1) + ' 步', () => select(i), 'compact'))
  const prev = button('上一步', () => select(index - 1), 'compact')
  const next = button('下一步', () => select(index + 1), 'compact')
  const run = button('调试所选节点', execute, 'primary')
  const modify = button('编辑此节点', () => { dialog.close(); edit(index) })
  const full = button('核验完整流程', () => { dialog.close(); verify() })
  const controls = node('fieldset', 'cx-live-controls',
    box('cx-actions', ...buttons), routes, box('cx-debug-form', field('核验成员 ID', user), fields),
    box('cx-header', box('cx-actions', prev, next), run), status, results, repairs,
    box('cx-actions', modify, full))
  const reset = () => {
    status.classList.remove('error')
    status.textContent = ''
    results.replaceChildren()
    repairs.replaceChildren()
  }
  controls.addEventListener('input', e => { if (!repairs.contains(e.target)) reset() })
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
  function select(position) {
    if (busy || !steps[position]) return
    reset()
    index = position
    buttons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(i === index)))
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
  function showTrace(trace) {
    results.replaceChildren(...selected.map(({ i }) => {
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
            (result.reviewPreview.after ? ' · 批准后调用 ' + result.reviewPreview.after.app +
              (result.reviewPreview.after.compensate ? ' · 失败补偿 ' + result.reviewPreview.after.compensate.app : '') : '')), node('span', '', '未提交')))
      }
    } catch (error) {
      if (error.trace) {
        showTrace(error.trace)
        diagnose(error.trace, error)
      }
      status.classList.add('error')
      const reason = ({ DENIED: '请检查成员权限和记录归属。', INVALID_INPUT: '请检查参数类型和必填项。',
        INVALID_OUTPUT: '请检查响应层级、归属字段和输出类型。', REVISION_CONFLICT: '配置已更新，请刷新后重新选择草稿。',
        QUOTA_EXCEEDED: '调用或记录数量超限，请缩小查询范围。' })[error.message]
      status.textContent = (error.step ? '第 ' + error.step + ' 步失败。' : '调试未完成。') +
        (reason || '请核对连接、认证及上游服务状态。')
    } finally { lock(false) }
  }
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  dialog.append(box('sheet', box('cx-header', node('h2', '', '逐节点调试 · ' + config.name), close),
    hint('每次调试会重新请求以下接口，只显示统计信息。调试不会发布或提交审批。请在完整核验时确认发布。'), controls))
  select(0)
  showDialog(dialog)
}
