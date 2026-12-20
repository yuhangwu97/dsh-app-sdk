import { httpAssistRoutes } from './http-assist.js'
import { bindOutput, parents, sourceIndex, upstreamFields } from './http-canvas.js'
import { identity, safePart } from './http-import.js'

const steps = plan => [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
const names = { 状态: 'status', 标题: 'title', 渠道: 'channel', 金额: 'amount', 优先级: 'priority' }
const ops = { 等于: 'eq', 为: 'eq', 是: 'eq', '=': 'eq', '==': 'eq', 不等于: 'ne', '!=': 'ne',
  包含: 'contains', 大于: 'gt', '>': 'gt', 大于等于: 'gte', '>=': 'gte',
  小于: 'lt', '<': 'lt', 小于等于: 'lte', '<=': 'lte' }
const readable = Object.fromEntries(Object.entries(ops).map(([key, op]) => [op, key]))
const number = key => Number(key) || '一二三四五六'.indexOf(key) + 1
const eligible = s => s.params.filter(p => ['path', 'query'].includes(p.in) && ['input', 'previous'].includes(p.from) &&
  safePart(p.name) && !identity(p.name, s.owner) && !/^(runid|idempotencykey)$/i.test(p.name.replace(/[_-]/g, '')))

function parse(message, focus, chain) {
  let text = message.replace(/[。！]$/, '').replace(/^(?:请|再|然后|把|将|帮我)\s*/, '')
  const prefix = /^(?:第\s*([1-6一二三四五六])\s*步|最后一步|这一步|这步)\s*(?:的|[，,：:])?\s*/.exec(text)
  const step = prefix?.[1] ? number(prefix[1]) : text.startsWith('最后一步') ? chain.length : focus
  text = text.slice(prefix?.[0].length ?? 0)
  if (/^(?:取消|清除|移除|去掉)(?:过滤|筛选|执行条件)(?:条件)?$/.test(text)) return { action: 'clear', step }

  const bind = /^([\w-]+)\s*(?:改用|改为|取自|绑定到?|来自|使用)\s*第\s*([1-6一二三四五六])\s*步\s*(?:的)?\s*(\w+)$/.exec(text)
  if (bind) return { action: 'bind', step, param: bind[1], source: number(bind[2]), output: bind[3] }

  const filter = /^(?:只处理|只保留|仅处理|仅保留|筛选|过滤|仅当)?\s*(上一步)?\s*(?:的)?\s*(\w+|状态|标题|渠道|金额|优先级)\s*(大于等于|小于等于|不等于|大于|小于|等于|包含|为|是|==|!=|>=|<=|=|>|<)\s*([A-Za-z0-9_.-]+|[\p{Script=Han}]+?)(?:\s*的(?:记录|数据|工单|订单)|时执行)?$/u.exec(text)
  if (filter) {
    // A filter on the rows produced by N is represented by a condition on N + 1.
    const rows = step < chain.length && !filter[1] && /^(?:只保留|仅保留)/.test(text)
    return { action: 'filter', step: rows ? step + 1 : step, field: Object.hasOwn(names, filter[2]) ? names[filter[2]] : filter[2],
      op: ops[filter[3]], value: filter[4] }
  }
  const updated = /^(?:把)?(?:条件|过滤值|比较值|筛选值)?\s*(?:改为|换成|改成)\s*([A-Za-z0-9_.-]+|[\p{Script=Han}]+)$/u.exec(text)
  const when = chain[step - 1]?.when
  if (updated && when) return { action: 'filter', step, field: when.field, op: when.op, value: updated[1] }
  const keep = /^(?:仅|只)(?:返回|输出|保留|显示)\s*(.+)$/.exec(text)
  if (keep) return { action: 'keep', step, outputs: keep[1].split(/[\s,，、和及]+/).map(key => Object.hasOwn(names, key) ? names[key] : key) }
  throw Error('请一次描述一项修改。可以指定步骤、引用已有别名，或用 AI 分析其他说法。')
}

function describe(rule) {
  return rule ? rule.field + ' ' + readable[rule.op] + ' ' + rule.value : '不过滤'
}

// A model returns only a candidate. The same local edit constraints, structural
// validation, diff and approval apply regardless of the source.
function change(plan, edit) {
  const chain = steps(plan)
  const index = edit.step - 1
  const target = chain[index]
  if (!target) throw Error('没有对应的步骤。过滤需要一个下游步骤来处理匹配的记录。')
  if (edit.action === 'keep') {
    const before = target.outputs.map(o => o.alias)
    if (!edit.outputs.length || edit.outputs.some(name => !before.includes(name)))
      throw Error('请从第 ' + edit.step + ' 步的现有输出中选择：' + before.join('、'))
    target.outputs = target.outputs.filter(o => edit.outputs.includes(o.alias))
    return '返回字段 · ' + before.join('、') + ' → ' + target.outputs.map(o => o.alias).join('、')
  }
  const upstream = upstreamFields(chain.slice(0, index))
  if (edit.action === 'bind') {
    const matches = eligible(target).filter(p => p.name === edit.param)
    if (matches.length !== 1) throw Error('请指定唯一的 Path 或 Query 业务参数，来源须为员工填写或前置结果。')
    const row = matches[0]
    const output = upstream.find(o => o.index === edit.source - 1 && o.alias === edit.output)
    if (!output) throw Error('请引用更早步骤的可用输出别名。')
    const before = row.from === 'input' ? '员工输入 ' + row.value : '第 ' + (sourceIndex(row, index) + 1) + ' 步 · ' + row.value
    bindOutput(target, row, index, output)
    return row.in + '.' + row.name + ' · ' + before + ' → ' + output.label + '（必填）'
  }
  if (target.when?.otherwise !== undefined) throw Error('此步含备用路径，请在画布上核对分支条件。')
  const before = describe(target.when)
  if (edit.action === 'clear') {
    if (!target.when) throw Error('此步没有过滤条件。')
    delete target.when
    if (!parents(target, index).length) target.independent = true
  } else if (edit.action === 'filter') {
    if (!upstream.some(o => o.index === index - 1 && o.alias === edit.field))
      throw Error('请使用上一步的输出别名。筛选某步返回的记录时，请在它的下一步设置条件。')
    if (!Object.hasOwn(readable, edit.op)) throw Error('不支持此比较方式。')
    target.when = { field: edit.field, op: edit.op, value: edit.value }
    delete target.independent
  } else throw Error('无法识别修改建议。')
  return '第 ' + index + ' 步结果 · ' + before + ' → ' + describe(target.when) +
    (target.independent ? '（改为独立执行）' : target.when ? '（不匹配时跳过）' : '（所有记录都执行）')
}

export function httpDialogue({ state, node, button, field, editor, designConnector }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const row = (...children) => box('hd-row', ...children)
  const hint = text => node('small', 'hd-note', text)
  const ask = Object.assign(node('input'), { maxLength: 120, autocomplete: 'off', spellcheck: false,
    placeholder: '第4步只返回 title 和 channel' })
  ask.setAttribute('aria-label', '描述流程修改')
  const feedback = hint('')
  feedback.setAttribute('role', 'status')
  const history = box('hd-stack')
  const preview = box('hd-stack')
  const routes = state.policy.paused ? [] : httpAssistRoutes(state)
  const route = node('select', '', ...routes.map((r, i) => new Option(r.label, String(i))))
  const receipt = hint('')
  const undo = button('撤销上次修改', () => submit(true), 'compact')
  undo.hidden = true
  const stack = []
  const same = snapshot => JSON.stringify(snapshot) === JSON.stringify(editor.snapshot())
  const reset = () => {
    preview.replaceChildren()
    feedback.textContent = ''
    feedback.classList.remove('hd-error')
  }
  function fail(error) {
    reset()
    feedback.textContent = error.message
    feedback.classList.add('hd-error')
  }
  function current() {
    const before = editor.snapshot()
    const chain = steps(before)
    if (chain.some(s => s.method !== 'GET')) throw Error('对话修改只支持 GET 查询，写入与审批请在设计器中单独配置。')
    const message = ask.value.trim()
    const last = stack.at(-1)
    const focus = last && same(last.after) ? last.step : chain.length
    return { before, chain, message, focus }
  }
  function propose(before, edit, reverting = false) {
    reset()
    if (!same(before)) throw Error('流程已更改，请基于新配置重新预览。')
    const after = reverting ? edit.before : structuredClone(before)
    const detail = reverting ? '将还原这次修改前的画布 · ' + edit.detail : change(after, edit)
    if (same(after)) throw Error('当前配置已经符合要求，无需修改。')
    editor.validate(after)
    const label = '第 ' + edit.step + ' 步 · ' + detail
    const apply = button('应用修改', () => {
      try {
        if (!same(before)) throw Error('预览后流程已更改，已保留你的编辑。请重新预览。')
        editor.validate(after)
        editor.load(after)
        editor.selectStep(edit.step - 1)
        if (reverting) stack.pop()
        else {
          stack.push({ before, after: editor.snapshot(), step: edit.step, detail })
          if (stack.length > 6) stack.shift()
        }
        undo.hidden = !stack.length
        history.replaceChildren(...stack.slice(-2).map(item => hint('已应用 · 第 ' + item.step + ' 步 · ' + item.detail)))
        ask.value = ''
        reset()
        feedback.textContent = '已更新画布，尚未保存。' + (stack.length ? '可以继续修改第 ' + stack.at(-1).step + ' 步。' : '')
      } catch (error) { fail(error) }
    }, 'primary')
    preview.append(box('hd-summary hd-stack', node('strong', '', label),
      row(hint('仅更改当前画布，保存后仍需核验。'), button('取消修改', reset, 'compact'), apply)))
  }
  function submit(revert = false) {
    reset()
    try {
      const { before, chain, message, focus } = current()
      if (revert || /^(撤销|撤回|撤销上次修改)$/.test(message)) {
        const last = stack.at(-1)
        if (!last || !same(last.after)) throw Error('当前画布与上次修改不同，无法安全撤销。')
        propose(before, last, true)
      } else propose(before, parse(message, focus, chain))
    } catch (error) { fail(error) }
  }

  // Consent covers exactly the displayed projection and the active route.
  // The comparison literal, when needed, is entered only after the model returns.
  function prepare() {
    reset()
    try {
      const { before, chain, message, focus } = current()
      if (!message) throw Error('请先描述需要修改的内容，勿填写密钥、个人信息或比较值。')
      let local
      try { local = parse(message, focus, chain) } catch { /* The model may understand other phrasing. */ }
      if (local?.action === 'filter') throw Error('这句话含有条件值，请直接点“预览修改”在本地处理。')
      const nodes = chain.map(s => ({
        params: eligible(s).map(p => p.name), outputs: upstreamFields([s]).map(o => o.alias),
        mode: s.when ? s.when.otherwise === undefined ? 'filter' : 'branch' : 'none',
      }))
      const dialogue = { message, focus, nodes }
      const consent = Object.assign(node('input'), { type: 'checkbox' })
      const run = button('请求 AI 修改建议', async () => {
        if (!consent.checked || controls.disabled) return
        if (!same(before)) return fail(Error('当前流程已变更，请重新核对发送范围。'))
        controls.disabled = true
        const { app, provider } = routes[route.selectedIndex]
        const id = crypto.randomUUID()
        receipt.textContent = '请求中 · ' + id
        try {
          const result = await designConnector({ method: 'httpAssist', id, confirm: true, app, provider, dialogue })
          if (result.requestId !== id || !result.proposal) throw Error()
          receipt.textContent = 'AI 请求号 ' + id + (result.usage ? ' · ' + result.usage.totalTokens + ' tokens' : '')
          if (!same(before)) return fail(Error('流程已更改，未采用旧版本的建议。'))
          const edit = result.proposal
          if (edit.action !== 'filter') {
            try { propose(before, edit) } catch (error) { fail(error) }
            return
          }
          const value = Object.assign(node('input'), { maxLength: 4096, autocomplete: 'off' })
          preview.replaceChildren(field('本地比较值 · 第 ' + edit.step + ' 步根据上一步 ' + edit.field + ' ' + readable[edit.op] + ' 筛选', value),
            row(button('取消修改', reset, 'compact'), button('预览条件', () => {
              if (!value.value.trim()) { feedback.textContent = '请填写本地比较值。'; value.focus(); return }
              try { propose(before, { ...edit, value: value.value }) } catch (error) { fail(error) }
            }, 'compact')))
        } catch (error) {
          receipt.textContent = '请按请求号核对调用与费用 · ' + id
          fail(Error(error.message === 'INVALID_INPUT' ? '请检查字段和描述是否包含敏感信息或不支持的字符。' :
            error.message === 'REVISION_CONFLICT' ? '配置已更改，请刷新后重新核对。' :
            '未获得可用的修改建议，已保留画布。请核对授权、额度与描述，或使用本地预览。'))
        } finally { controls.disabled = false }
      }, 'primary')
      run.disabled = true
      consent.onchange = () => { run.disabled = !consent.checked }
      preview.append(box('ha ha-model hd-stack', field('授权应用与模型路由', route, '仅发送下方内容，可能产生模型费用。请移除敏感信息和比较值。'),
        node('pre', '', JSON.stringify(dialogue, null, 2)),
        row(node('label', 'hd-check', consent, '同意将以上内容发送给所选模型'), button('取消修改', reset, 'compact'), run)))
    } catch (error) { fail(error) }
  }
  ask.oninput = reset
  ask.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit() }
  }
  route.onchange = () => { if (!controls.disabled) prepare() }
  const controls = node('fieldset', 'cx-live-controls hd-stack', history,
    row(ask, button('预览修改', () => submit(), 'compact'), routes.length ? button('AI 理解这句话', prepare, 'compact') : null, undo),
    hint('默认沿用上次对话的步骤，首次默认最后一步。可以说“第4步只处理上一步 status 为 open 的记录”，再说“改成 closed”或“清除过滤”。也可以说“第3步的 customerId 改用第1步 customerId”。'),
    feedback, preview, receipt)
  return box('hd', node('details', 'hd-import', node('summary', '', '对话式修改 · 选择输出、调整参数来源或过滤记录'), controls))
}
