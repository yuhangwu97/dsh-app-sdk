import { httpAssistRoutes } from './http-assist.js'
import { suggestAfter, policyEdit } from './http-intent.js'
import { bindOutput, parents, sourceIndex, streamInputs, upstreamFields } from './http-canvas.js'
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

const rules = when => when ? [when, ...(when.extra ?? [])] : []
const reviewAction = action => action === 'review' || action === 'removeReview'

function parse(message, focus, chain, recent, writeApps) {
  let text = message.replace(/[。！]$/, '').replace(/^(?:请|再|然后|把|将|帮我)\s*/, '')
  const prefix = /^(?:第\s*([1-6一二三四五六])\s*步|最后一步|这一步|这步)\s*(?:的|[，,：:])?\s*/.exec(text)
  const step = prefix?.[1] ? number(prefix[1]) : text.startsWith('最后一步') ? chain.length : focus
  text = text.slice(prefix?.[0].length ?? 0)
  const rename = /^(?:人工)?审批(?:标题|名称)\s*(?:改为|改成|设为|换成|叫|为|是|[:：])\s*(.+)$/.exec(text)
  const addReview = /^(?:增加|添加|开启|启用|加入|发起|提交)(?:应用内)?(?:人工)?审批(?:节点)?$/.test(text)
  const removeReview = /^(?:取消|移除|去掉|关闭|删除)(?:应用内)?(?:人工)?审批(?:节点)?$/.test(text)
  const repair = /^(开启|启用|允许|关闭|禁用)自动(?:适配|修复)\s*(?:GET\s*)?(?:响应|返回)层级$/i.exec(text)
  if (repair) {
    if (prefix) throw Error('响应层级自动适配适用于全部 GET 步骤，请去掉步骤编号。')
    return { action: 'repairResponse', step: chain.length, enabled: !['关闭', '禁用'].includes(repair[1]) }
  }
  const policy = policyEdit(text)
  if (policy) {
    if (prefix && step !== chain.length) throw Error('请在查询末尾配置审批级数和恢复方式。')
    return { action: 'policy', step: chain.length, policy }
  }
  if (/^(?:(?:\d+|[一二两三四五六七八九十多]+)\s*级\s*)?(?:审批|审核|复核)(?:通过|同意|成功)?后/.test(text)) {
    if (prefix && step !== chain.length) throw Error('请在查询末尾配置审批后执行的写入应用。')
    const suggestion = suggestAfter(text, writeApps, chain.at(-1))
    if (!suggestion?.after) throw Error(suggestion?.warning ?? '请在画布的人工审批中选择已发布应用，并核对字段映射。')
    return { action: 'continue', step: chain.length, after: suggestion.after, label: suggestion.title }
  }
  if (rename || addReview || removeReview) {
    if (prefix && step !== chain.length) throw Error('人工审批只能放在整个查询流程的末尾。')
    return { action: removeReview ? 'removeReview' : 'review', step: chain.length,
      ...(rename && { label: rename[1].trim() }) }
  }
  const retry = /^(?:遇到|发生|出现)?(?:服务)?(?:异常|失败|报错|错误)?(?:时|就)?\s*(?:最多|自动)?重试(?:次数)?(?:改成|改为|设为|为)?\s*(\d+|一|二|两)\s*次?$/.exec(text)
  if (retry) return { action: 'retry', step, count: Number(({ 一: 1, 二: 2, 两: 2 })[retry[1]] ?? retry[1]) }
  if (/^(?:不再|不|取消|关闭|禁止)(?:异常|自动)?重试$/.test(text)) return { action: 'retry', step, count: 0 }
  const limit = /^(?:最多(?:处理|循环|执行|读取|查)?|(?:只)?(?:处理|取|读取)前|(?:循环|逐条处理)上限(?:为|改为|改成|设为)?)\s*(\d+)\s*条?$/.exec(text)
  if (limit) return { action: 'limit', step, count: Number(limit[1]) }
  if (/^(?:去掉|取消|清除)(?:循环|处理|逐条处理)(?:上限|限制)$/.test(text))
    return { action: 'limit', step, count: null }
  const failure = /^(?:遇到|发生|出现)?(?:服务)?(?:异常|失败|报错|错误)(?:时|就)?\s*(跳过(?:此条|该条|当前记录|这条)?(?:继续)?|继续|终止|停止|中止)(?:执行|处理|流程)?$/.exec(text)
  if (failure) return { action: 'errors', step, skip: /跳过|继续/.test(failure[1]) }
  const mode = /^(?:条件)?(?:改为|改成|设为|切换到|切换为)?\s*(任一|任意一个|任意|所有|全部|同时)(?:条件|一项|一条)?(?:都|需)?满足(?:即可)?$/.exec(text)
  if (mode) return { action: 'mode', step, mode: mode[1].startsWith('任') ? 'any' : 'all' }
  if (/^(?:取消|清除|移除|去掉)(?:全部|所有)?(?:过滤|筛选|执行条件)(?:条件)?$/.test(text))
    return { action: 'clear', step, all: /全部|所有/.test(text) }

  const bind = /^([\w-]+)\s*(?:改用|改为|取自|绑定到?|来自|使用)\s*第\s*([1-6一二三四五六])\s*步\s*(?:的)?\s*(\w+)$/.exec(text)
  if (bind) return { action: 'bind', step, param: bind[1], source: number(bind[2]), output: bind[3] }

  const extra = /^(?:还要满足|还需满足|同时满足|并且|追加条件|增加条件|添加条件)\s*/.exec(text)
  const filter = /^(?:只处理|只保留|仅处理|仅保留|筛选|过滤|仅当)?\s*(上一步)?\s*(?:的)?\s*(\w+|状态|标题|渠道|金额|优先级)\s*(大于等于|小于等于|不等于|大于|小于|等于|包含|为|是|==|!=|>=|<=|=|>|<)\s*([A-Za-z0-9_.-]+|[\p{Script=Han}]+?)(?:\s*的(?:记录|数据|工单|订单)|时执行)?$/u.exec(text.slice(extra?.[0].length ?? 0))
  if (filter) {
    // A filter on the rows produced by N is represented by a condition on N + 1.
    const rows = step < chain.length && !filter[1] && /^(?:只保留|仅保留)/.test(text)
    return { action: extra ? 'append' : 'filter', step: rows ? step + 1 : step, field: Object.hasOwn(names, filter[2]) ? names[filter[2]] : filter[2],
      op: ops[filter[3]], value: filter[4] }
  }
  const updated = /^(?:把)?(?:条件|过滤值|比较值|筛选值)?\s*(?:改为|换成|改成)\s*([A-Za-z0-9_.-]+|[\p{Script=Han}]+)$/u.exec(text)
  const when = chain[step - 1]?.when
  if (updated && when) {
    const rule = when.extra?.length ? rules(when).find(r => step === focus && r.field === recent) : when
    if (!rule) throw Error('这一步有多个条件，请指明字段，例如“priority 为 high”。')
    return { action: 'filter', step, field: rule.field, op: rule.op, value: updated[1] }
  }
  const keep = /^(?:仅|只)(?:返回|输出|保留|显示)\s*(.+)$/.exec(text)
  if (keep) return { action: 'keep', step, outputs: keep[1].split(/[\s,，、和及]+/).map(key => Object.hasOwn(names, key) ? names[key] : key) }
  throw Error('请一次描述一项修改。可以指定步骤、引用已有别名，或用 AI 分析其他说法。')
}

function describe(when) {
  return when ? rules(when).map(rule => rule.field + ' ' + readable[rule.op] + ' ' + rule.value)
    .join(when.mode === 'any' ? ' 或 ' : ' 且 ') : '不过滤'
}

function localOnly(message, plan, chain) {
  // Do not echo existing values or the approval title in a follow-up question.
  const compact = message.replace(/\s/g, '').toLowerCase()
  const text = compact.replace(/第[1-6]步/g, '')
  const values = [plan.review?.label, ...chain.flatMap(step => rules(step.when).map(rule => rule.value))]
  return values.some(value => value?.trim() && text.includes(value.replace(/\s/g, '').toLowerCase())) ||
    /审批(?:标题|名称).*(?:为|是|叫|改成|换成)|(?:等于|大于|小于|包含|改成|换成|(?:状态|标题|渠道|金额|优先级|\w+)(?:为|是))\S|(?:为|是)[a-z0-9_]|(?:最多|上限|取前)(?:处理|循环|执行|读取|查|为)?\d/.test(compact) ||
    /\b(?:equals?|contains?|eq|ne|gt|gte|lt|lte)\s+\S/i.test(message)
}

function iteration(chain, index, edit) {
  if (!streamInputs(chain)[index]?.length) throw Error('请指定逐条读取上游列表的步骤。列表查询本身不执行循环。')
  const target = chain[index]
  if (edit.action === 'limit') {
    const limit = n => n === undefined ? '全部记录' : '前 ' + n + ' 条'
    const before = limit(target.eachLimit)
    if (edit.count === null) delete target.eachLimit
    else {
      if (!Number.isInteger(edit.count) || edit.count < 1 || edit.count > 50) throw Error('循环上限请填 1 至 50 的整数。')
      target.eachLimit = edit.count
    }
    return '循环范围 · ' + before + ' → ' + limit(target.eachLimit) + '（先取范围再筛选，全流程最多 24 次业务请求）'
  }
  const strategy = s => s.onError === 'skip' ? '跳过该条继续' : '终止流程'
  const before = strategy(target)
  if (edit.skip) target.onError = 'skip'
  else delete target.onError
  return 'HTTP 500、502、503 · ' + before + ' → ' + strategy(target) + '。超时、权限或响应校验失败仍会终止。'
}

// A model returns only a candidate. The same local edit constraints, structural
// validation, diff and approval apply regardless of the source.
function change(plan, edit) {
  const chain = steps(plan)
  const index = edit.step - 1
  const target = chain[index]
  if (!target) throw Error('没有对应的步骤。过滤需要一个下游步骤来处理匹配的记录。')
  if (edit.action === 'retry') {
    if (![0, 1, 2].includes(edit.count)) throw Error('GET 异常重试次数只允许 0、1 或 2。')
    const before = target.retry ?? 0
    if (edit.count) target.retry = edit.count
    else delete target.retry
    return '异常重试 · ' + before + ' 次 → ' + edit.count + ' 次。仅 GET 返回 500、502、503 时重试，计入 24 次总预算。'
  }
  if (edit.action === 'repairResponse') {
    if (edit.enabled) plan.autoRepairResponse = true
    else delete plan.autoRepairResponse
    return edit.enabled ? '全部 GET 步骤 · 开启响应层级自动适配，仅在唯一候选复验通过时采用。'
      : '全部 GET 步骤 · 关闭响应层级自动适配，严格按配置的层级读取。'
  }
  if (edit.action === 'policy') {
    const after = plan.review?.after
    if (!after) throw Error('请先在人工审批节点选择批准后执行的应用。')
    if (edit.policy.levels) {
      const before = after.levels ?? 1
      after.levels = edit.policy.levels
      return '审批级数 · ' + before + ' 级 → ' + after.levels + ' 级，每级由不同的人处理，管理员终审。'
    }
    const mode = value => value ? '按原单自动恢复' : '人工核对后继续'
    const before = mode(after.autoResume)
    after.autoResume = edit.policy.autoResume
    return '中断恢复 · ' + before + ' → ' + mode(after.autoResume)
  }
  if (edit.action === 'continue') {
    const previous = plan.review?.after
    const stages = value => value ? [value, ...(value.next ?? [])] : []
    const prior = stages(previous)
    const proposed = stages(edit.after)
    if (prior.some((s, i) => s.app !== proposed[i]?.app ||
        (s.compensate && s.compensate.app !== proposed[i]?.compensate?.app)))
      throw Error('更换或移除已有写入、补偿应用，请在画布中核对并调整。')
    const describeAction = action => action.app + '（' + (action.bindings.map(b => b.field + ' → ' + b.param).join('、') || '无映射') + '）'
    const describeAfter = action => action ? (action.levels ?? 1) + ' 级审批，' + stages(action).map(s =>
      describeAction(s) + (s.compensate ? '，失败补偿 ' + describeAction(s.compensate) : '，无补偿')).join(' → ') +
      (action.autoResume ? '，中断后自动恢复' : '，中断后人工恢复') : '无后续写入'
    // Extending a chain preserves the mappings already reviewed on the canvas.
    const [after, ...next] = proposed.map((s, i) => ({ ...s, ...prior[i] }))
    if (next.length) after.next = next
    if (edit.after.levels !== undefined) after.levels = edit.after.levels
    if (edit.after.autoResume !== undefined) after.autoResume = edit.after.autoResume
    plan.review = { label: plan.review?.label ?? edit.label, after }
    return '审批后执行 · ' + describeAfter(previous) + ' → ' + describeAfter(after)
  }
  if (reviewAction(edit.action)) {
    if (target !== plan.request) throw Error('人工审批只能放在整个查询流程的末尾。')
    const before = plan.review?.label ?? '关闭'
    if (edit.action === 'removeReview') delete plan.review
    else plan.review = { ...plan.review, label: edit.label }
    return '应用内人工审批 · ' + before + ' → ' + (plan.review?.label ?? '关闭')
  }
  if (edit.action === 'limit' || edit.action === 'errors') return iteration(chain, index, edit)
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
  const before = describe(target.when)
  if (edit.action === 'clear') {
    if (!target.when) throw Error('此步没有过滤条件。')
    if (target.when.otherwise !== undefined) throw Error('此步含备用路径，请在画布上核对分支条件。')
    if (target.when.extra?.length && !edit.all) throw Error('这一步有多个条件。请在画布逐条删除，或明确说“清除所有过滤条件”。')
    delete target.when
    if (!parents(target, index).length) target.independent = true
  } else if (edit.action === 'mode') {
    if (!target.when?.extra?.length) throw Error('请先设置至少两个条件，再选择全部或任一满足。')
    if (edit.mode !== (target.when.mode ?? 'all')) target.when.mode = edit.mode
  } else if (edit.action === 'filter' || edit.action === 'append') {
    if (!upstream.some(o => o.index === index - 1 && o.alias === edit.field))
      throw Error('请使用上一步的输出别名。筛选某步返回的记录时，请在它的下一步设置条件。')
    if (!Object.hasOwn(readable, edit.op)) throw Error('不支持此比较方式。')
    const next = { field: edit.field, op: edit.op, value: edit.value }
    const when = target.when
    if (!when) target.when = next
    else if (edit.action === 'append') {
      if (when.extra?.length >= 3) throw Error('每步最多 4 条条件。请先移除不需要的条件。')
      if (when.mode === 'any') throw Error('已有条件按“任一满足”组合。请先切换为“全部满足”，或在画布中追加。')
      if (rules(when).some(r => r.field === next.field && r.op === next.op && r.value === next.value))
        throw Error('已包含相同的条件。')
      when.extra = [...(when.extra ?? []), next]
    } else {
      const matches = rules(when).filter(r => r.field === next.field)
      if (when.extra?.length && matches.length !== 1)
        throw Error('存在多个条件，请指定唯一的已有字段，或使用“追加条件”。')
      // Preserve the other clauses, grouping and alternate path on an in-place edit.
      Object.assign(matches[0] ?? when, next)
    }
    delete target.independent
  } else throw Error('无法识别修改建议。')
  return '第 ' + index + ' 步结果 · ' + before + ' → ' + describe(target.when) +
    (target.independent ? '（改为独立执行）' : target.when?.otherwise ? '（不匹配时仍走原备用路径）' :
      target.when ? '（不匹配时跳过）' : '（所有记录都执行）')
}

export function httpDialogue({ state, writeApps = [], node, button, field, editor, designConnector }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const row = (...children) => box('hd-row', ...children)
  const hint = text => node('small', 'hd-note', text)
  const ask = Object.assign(node('input'), { maxLength: 120, autocomplete: 'off', spellcheck: false,
    placeholder: '第4步最多处理 2 条' })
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
    if (chain.some(s => s.method !== 'GET')) throw Error('对话修改只支持 GET 查询流程，业务写入请在设计器中单独配置。')
    const message = ask.value.trim()
    const last = stack.length && same(stack.at(-1).after) ? stack.at(-1) : undefined
    return { before, chain, message, focus: last?.step ?? chain.length, recent: last?.field }
  }
  function propose(before, edit, reverting = false) {
    reset()
    if (!same(before)) throw Error('流程已更改，请基于新配置重新预览。')
    const after = reverting ? edit.before : structuredClone(before)
    const detail = reverting ? '撤销此前的修改 · ' + edit.detail : change(after, edit)
    if (same(after)) throw Error('当前配置已经符合要求，无需修改。')
    editor.validate(after)
    const label = edit.action === 'repairResponse' ? detail : '第 ' + edit.step + ' 步 · ' + detail
    const apply = button('应用修改', () => {
      try {
        if (!same(before)) throw Error('预览后流程已更改，已保留你的编辑。请重新预览。')
        editor.validate(after)
        editor.load(after)
        editor.selectStep(edit.step - 1)
        if (reverting) stack.pop()
        else {
          stack.push({ before, after: editor.snapshot(), step: edit.step, action: edit.action, field: edit.field, detail })
          if (stack.length > 6) stack.shift()
        }
        undo.hidden = !stack.length
        history.replaceChildren(...stack.slice(-2).map(item => hint('已应用 · 第 ' + item.step + ' 步 · ' + item.detail)))
        ask.value = ''
        reset()
        feedback.textContent = '已更新画布，尚未保存。' + (stack.length ? '可以继续修改第 ' + stack.at(-1).step + ' 步。' : '')
      } catch (error) { fail(error) }
    }, 'primary')
    const reviewChanged = JSON.stringify(before.review) !== JSON.stringify(after.review)
    const reviewImpact = reviewChanged || !!after.review?.after || (after.review && (edit.action === 'errors' || edit.action === 'limit'))
    const write = after.review?.after
    const removed = before.review?.after && !write
    preview.append(box((reviewImpact ? 'hd-warning' : 'hd-summary') + ' hd-stack', node('strong', '', label),
      reviewImpact ? hint(after.review ?
        '审批「' + after.review.label + '」仅在员工明确提交、查询有匹配结果且未跳过异常时创建。' +
          (write ? (write.levels ?? 1) + ' 级审批，管理员终审后按序执行 ' + [write, ...(write.next ?? [])].map(s =>
            s.app + (s.compensate ? '（补偿 ' + s.compensate.app + '）' : '（无补偿）')).join(' → ') +
            '，每批最多 10 条。' + (write.autoResume ? '已开启中断后自动恢复。' : '中断后人工恢复。') :
            '审批通过只记录决定，不写入外部系统。') :
        '发布后将移除人工审批节点，新查询不再提交审批。') : null,
      removed ? hint('同时移除所有写入和补偿应用 ' + [before.review.after, ...(before.review.after.next ?? [])]
        .flatMap(s => s.compensate ? [s.app, s.compensate.app] : [s.app]).join('、') + '。') : null,
      row(hint('仅更改当前画布，保存后仍需核验。'), button('取消修改', reset, 'compact'), apply)))
  }
  // Only the shape of the change comes from AI. Literals stay on this device.
  function offer(before, edit) {
    const compare = edit.action === 'filter' || edit.action === 'append'
    const key = compare ? 'value' : edit.action === 'review' ? 'label' : edit.action === 'limit' ? 'count' : null
    if (!key || edit[key] !== undefined) return propose(before, edit)
    const title = compare ? '本地比较值 · 第 ' + edit.step + ' 步根据上一步 ' + edit.field + ' ' + readable[edit.op] + ' 筛选' :
      key === 'label' ? '本地审批标题 · 保留已有后续操作' : '第 ' + edit.step + ' 步循环上限 · 1 至 50 条'
    const input = Object.assign(node('input'), { maxLength: compare ? 4096 : key === 'label' ? 60 : 2, autocomplete: 'off' })
    if (key === 'label') input.value = before.review?.label ?? '人工审批'
    if (key === 'count') input.inputMode = 'numeric'
    preview.replaceChildren(field(title, input), row(button('取消修改', reset, 'compact'),
      button(compare ? '预览条件' : key === 'label' ? '预览审批' : '预览循环', () => {
        if (!input.value.trim()) { feedback.textContent = '请先填写' + title.split(' · ')[0] + '。'; input.focus(); return }
        const value = key === 'count' ? Number(input.value) : compare ? input.value : input.value.trim()
        try { propose(before, { ...edit, [key]: value }) } catch (error) { fail(error) }
      }, 'compact')))
    input.focus()
  }
  function submit(revert = false) {
    reset()
    try {
      const { before, chain, message, focus, recent } = current()
      if (revert || /^(撤销|撤回|撤销上次修改)$/.test(message)) {
        const last = stack.at(-1)
        if (!last || !same(last.after)) throw Error('当前画布与上次修改不同，无法安全撤销。')
        propose(before, last, true)
      } else offer(before, parse(message, focus, chain, recent, writeApps))
    } catch (error) { fail(error) }
  }

  // Consent covers exactly the displayed projection and the active route.
  // Approval titles, comparison values and limits are filled in locally.
  function prepare() {
    reset()
    try {
      const { before, chain, message, focus, recent } = current()
      if (!message) throw Error('请先描述需要修改的内容，勿填写密钥、个人信息、审批标题或比较值。')
      let local
      try { local = parse(message, focus, chain, recent, writeApps) } catch { /* The model may understand other phrasing. */ }
      if (local?.action === 'repairResponse') throw Error('请点“预览修改”在本地核对整个流程的自动适配设置。')
      if (['continue', 'policy'].includes(local?.action) || /(?:审批|审核|复核)(?:通过|同意|成功)?后|补偿|自动恢复|自动续跑|级审批/.test(message))
        throw Error('请直接点“预览修改”在本地核对审批、写入、补偿和恢复设置。')
      if (local?.action === 'removeReview' || local?.action === 'limit' || local?.value !== undefined || local?.label ||
          localOnly(message, before, chain))
        throw Error('审批标题、比较值、循环上限和取消审批请直接点“预览修改”在本地处理。')
      const streams = streamInputs(chain)
      const nodes = chain.map((s, i) => ({
        params: eligible(s).map(p => p.name), outputs: upstreamFields([s]).map(o => o.alias),
        mode: s.when ? s.when.otherwise === undefined ? 'filter' : 'branch' : 'none',
        stream: !!streams[i].length, conditions: rules(s.when).length,
      }))
      const dialogue = { message, focus, nodes }
      const consent = Object.assign(node('input'), { type: 'checkbox' })
      const selected = route.selectedIndex
      const valid = () => preview.contains(consent) && consent.checked && route.selectedIndex === selected &&
        ask.value.trim() === message && same(before)
      const run = button('请求 AI 修改建议', async () => {
        if (!consent.checked || controls.disabled) return
        if (!valid()) return fail(Error('当前流程或描述已变更，请重新核对发送范围。'))
        controls.disabled = true
        const { app, provider } = routes[route.selectedIndex]
        const id = crypto.randomUUID()
        receipt.textContent = '请求中 · ' + id
        try {
          const result = await designConnector({ method: 'httpAssist', id, confirm: true, app, provider, dialogue })
          if (result.requestId !== id || !result.proposal) throw Error()
          receipt.textContent = 'AI 请求号 ' + id + (result.usage ? ' · ' + result.usage.totalTokens + ' tokens' : '')
          if (!valid()) return fail(Error('流程或描述已更改，未采用旧版本的建议。'))
          if (['removeReview', 'continue', 'policy'].includes(result.proposal.action) ||
              ['label', 'value', 'count', 'all', 'after', 'policy', 'levels', 'autoResume'].some(key => Object.hasOwn(result.proposal, key))) throw Error()
          const edit = result.proposal
          try { offer(before, edit.action === 'retry' ? { ...edit, count: edit.retry } : edit) } catch (error) { fail(error) }
        } catch (error) {
          receipt.textContent = '请按请求号核对调用与费用 · ' + id
          fail(Error(error.message === 'INVALID_INPUT' ? '请检查字段和描述是否包含敏感信息或不支持的字符。' :
            error.message === 'REVISION_CONFLICT' ? '配置已更改，请刷新后重新核对。' :
            '未获得可用的修改建议，已保留画布。请核对授权、额度与描述，或使用本地预览。'))
        } finally { controls.disabled = false }
      }, 'primary')
      run.disabled = true
      consent.onchange = () => { run.disabled = !consent.checked }
      preview.append(box('ha ha-model hd-stack', field('授权应用与模型路由', route, '仅发送下方内容，可能产生模型费用。请移除敏感信息、比较值和审批标题。'),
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
    hint('一次改一项。默认沿用上次对话的步骤，首次默认最后一步。例如“第4步只处理上一步 status 为 open 的记录”，再说“还要满足 priority 为 high”“改为任一条件满足”。'),
    hint('也可以说“第4步异常重试 2 次”“第4步取消重试”“遇到异常就终止”“增加人工审批”“审批标题改为工单升级审批”或“取消审批”。'),
    hint('可说“两级审批通过后创建工单，再创建任务，失败时依次撤销任务、撤销工单”，再说“改为三级审批”“开启自动恢复”或“关闭自动恢复”。写入和补偿须选已核对的操作。'),
    hint('也可说“开启自动适配响应层级”或“关闭自动适配响应层级”，应用于整个查询流程。'),
    feedback, preview, receipt)
  return box('hd', node('details', 'hd-import', node('summary', '', '对话式修改 · 字段、条件、循环、异常与审批'), controls))
}
