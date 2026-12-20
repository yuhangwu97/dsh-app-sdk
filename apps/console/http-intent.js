import { parents, streamInputs, upstreamFields } from './http-canvas.js'
import { afterEditor, validateAfter } from './http-after.js'
import { outputChoices, sameService, writeSource } from './http-planner.js'

export const exampleGoal = '并行查询客户和权益，逐条读取未关闭的工单，最多处理 10 条，服务异常时跳过该条，提交升级审批'
export const exampleContinuation = '并行查询客户和权益，逐条读取未关闭的工单，最多处理 10 条，服务异常重试 1 次，审批通过后创建工单，失败时撤销工单'
export const exampleStages = '并行查询客户和权益，逐条读取未关闭的工单，最多处理 10 条，服务异常重试 1 次，两级审批通过后创建工单，再创建任务，失败时依次撤销任务、撤销工单，中断后自动恢复'
const loopCue = /逐一|逐条|逐笔|逐个|每(?:一)?[条个笔张]|循环|遍历|依次|批量|for each|\beach\b/i
const reviewCue = /审批|审核|复核|人工确认|approve|approval|review/i
const noReview = /(?:无需|不必|禁止|不要|不用|不需要|不再|取消|跳过)(?:发起|提交)?(?:\s*(?:\d+|[一二两三多])级)?(?:人工)?(?:审批|审核|复核)/
const operators = { eq: '等于', ne: '不等于', contains: '包含', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于' }
const names = { 状态: ['status', 'state'], 优先级: ['priority'], 金额: ['amount', 'total'], 数量: ['count', 'quantity', 'qty'] }
const signal = {
  eq: /^(?:等于|为|是|=|==)$/, ne: /^(?:不等于|不为|不是|!=)$/, contains: /^包含$/,
  gt: /^(?:大于|超过|高于|>)$/, lt: /^(?:小于|低于|<)$/,
  gte: /^(?:大于等于|不低于|>=)$/, lte: /^(?:小于等于|不高于|<=)$/,
}

// Select only among operations from the uploaded documents. With equally
// relevant candidates prefer an existing dependency chain, never a write.
export function targetWeight(goal, op, flow, operations) {
  const words = [op.name, op.step.path, ...op.step.outputs.map(o => o.alias)].join(' ').toLowerCase()
  let score = flow?.order.length ?? 1
  if (loopCue.test(goal) && flow?.order.slice(0, -1).some(i => operations[i].step.list)) score += 12
  for (const [cue, match] of [
    [/工单|tickets?/i, /ticket|工单/], [/订单|orders?/i, /order|订单/],
    [/报销|expenses?/i, /expense|报销/], [/发票|invoice/i, /invoice|发票/],
    [/员工|employee/i, /employee|员工/], [/客户|customer/i, /customer|客户/],
    [/权益|benefit/i, /benefit|权益|current-plan/],
  ]) if (cue.test(goal) && match.test(words)) score += 2
  if (/详情|明细|details?/i.test(goal) && !op.step.list) score += 3
  if (!loopCue.test(goal) && /列表|清单|\blist\b/i.test(goal) && op.step.list) score += 5
  if (op.name && goal.toLowerCase().includes(op.name.toLowerCase())) score += 16
  return score
}

function conditions(goal) {
  const rules = []
  const comparison = /(状态|优先级|金额|数量|[A-Za-z_][\w.-]*)\s*(大于等于|小于等于|不等于|不低于|不高于|不为|不是|等于|包含|大于|超过|高于|小于|低于|是|为|==|!=|>=|<=|=|>|<)\s*["'“]?([a-zA-Z0-9_.-]+)/g
  for (const [, name, verb, value] of goal.matchAll(comparison)) {
    const op = Object.keys(signal).find(key => signal[key].test(verb))
    rules.push({ name, op, value })
  }
  if (!rules.some(r => ['状态', 'state', 'status'].includes(r.name))) {
    if (/未关闭|未关单|尚未关闭|排除(?:已)?关闭|not closed/i.test(goal))
      rules.push({ name: '状态', op: 'ne', code: 'closed', question: '“关闭”在业务系统中的状态码是什么？' })
    else if (/已关闭/.test(goal)) rules.push({ name: '状态', op: 'eq', code: 'closed' })
    else if (/待处理|未处理/.test(goal)) rules.push({ name: '状态', op: 'eq', code: 'open' })
  }
  if (/高优先级|high priority/i.test(goal) && !rules.some(r => ['优先级', 'priority'].includes(r.name)))
    rules.push({ name: '优先级', op: 'eq', code: 'high' })
  if (!rules.length && /筛选|过滤|仅当|如果|满足条件|排除|只处理|只查|分支|filter/i.test(goal)) rules.push({})
  return rules
}

function matches(output, name) {
  if (!name) return false
  const candidates = Object.hasOwn(names, name) ? names[name] : [name.toLowerCase()]
  return [output.alias, output.field.split('.').at(-1)].some(key => candidates.includes(key.toLowerCase()))
}

// Only offer a second path with the same declared request, identity and output
// layout. Credential slots and service origins never change via this control.
function alternatives(op, operations) {
  const shape = ({ step }) => JSON.stringify([step.params, step.responsePath, step.list, step.owner, step.outputs])
  const original = shape(op)
  return operations.filter(other => other.step.method === 'GET' && other.step.path !== op.step.path &&
    sameService(op, other) && shape(other) === original)
}

const levelNumber = key => ({ 一: 1, 二: 2, 两: 2, 三: 3 })[key] ?? Number(key)
const levelsError = '目前支持 1 至 3 级审批，请明确审批级数。'
const recoveryCommand = /^(?:运行)?(?:中断后|中断时|服务重启后|重启后)?(?:允许|开启|打开|启用|需要|支持)?自动(?:恢复|续跑)$/
const disabledRecovery = /^(?:运行)?(?:中断后|中断时|服务重启后|重启后)?(?:(?:不|不要|不需要|无需|禁止|关闭|禁用|取消)自动(?:恢复|续跑)|(?:改为)?人工(?:恢复|续跑))$/

export function policyEdit(message) {
  const text = message.replace(/\s/g, '')
  const level = /^(?:审批(?:级数|层级|流程)?)?(?:改为|改成|设为|调整为|采用|启用|开启)?(\d+|[一二两三四五六七八九十多]+)级(?:审批|审核|复核)?$/.exec(text)
  if (level) {
    const levels = levelNumber(level[1])
    if (![1, 2, 3].includes(levels)) throw Error(levelsError)
    return { levels }
  }
  if (recoveryCommand.test(text)) return { autoResume: true }
  if (disabledRecovery.test(text)) return { autoResume: false }
}

// The model may reorder only the action clause. Approval, read policy and
// recovery always come from the original local statement.
export function actionRequest(goal) {
  const action = /(?:(\d+|[一二两三四五六七八九十多]+)\s*级\s*)?(?:审批|审核|复核)(?:通过|同意|成功|完成)?后[，,]?\s*/.exec(goal)
  if (!action || noReview.test(goal)) return
  const levels = action[1] && levelNumber(action[1])
  if (action[1] && ![1, 2, 3].includes(levels)) return { warning: levelsError }
  const recovery = new Set()
  let recoverySuffix = ''
  const splitClauses = (text, trailing = false) => text.split(/[，,。；;]/).map(s => s.trim()).filter(s => {
    const compact = s.replace(/\s/g, '')
    if (recoveryCommand.test(compact)) recovery.add(true)
    else if (disabledRecovery.test(compact)) recovery.add(false)
    else return !!compact
    if (trailing) recoverySuffix = '，' + s
    return false
  })
  const before = splitClauses(goal.slice(0, action.index))
  const fragments = splitClauses(goal.slice(action.index + action[0].length), true)
  if (recovery.size > 1 || before.some(s => /自动恢复|自动续跑/.test(s)))
    return { warning: '中断恢复需求不明确，请在下方逐阶段确认操作和恢复方式。' }
  const [resume] = recovery
  if (!fragments.length) return { warning: '请先选择审批通过后执行的业务应用。' }
  const undoAt = fragments.findIndex(s => /^(?:若|如|如果)?(?:写入|执行|操作)?(?:明确)?(?:失败|(?:自动)?(?:补偿|回滚))/.test(s))
  const split = parts => parts.join('，')
    .split(/[，、]|然后|接着|之后再|后再|并且|→|->|(?<=[\p{Script=Han}a-z0-9_])(?:再|并)(?=创建|生成|提交|发起|更新|修改|发送|指派|分配|安排|登记|建单|建任务)/iu)
    .map(s => s.trim())
  const names = split(undoAt < 0 ? fragments : fragments.slice(0, undoAt))
  const prefix = goal.slice(0, action.index + action[0].length)
  const clause = fragments.join('，')
  const autoUndo = undoAt === fragments.length - 1 &&
    /^(?:若|如|如果)?(?:写入|执行|操作)?(?:明确)?(?:失败(?:时|后)?)?(?:自动)?(?:按)?(?:逆序|依次)?(?:自动)?(?:补偿|回滚|撤销)(?:已成功(?:的)?(?:操作|记录|写入))?$/.test(fragments[undoAt].replace(/\s/g, ''))
  let undoNames = []
  if (undoAt >= 0 && !autoUndo) {
    const undo = fragments.slice(undoAt)
    undo[0] = undo[0].replace(/^(?:若|如|如果)?(?:写入|执行|操作)?(?:明确)?(?:失败|补偿|回滚)(?:时|后)?[：:]?\s*/, '')
    if (!undo[0]) undo.shift()
    if (names.length > 1 && !/^(?:自动)?(?:依次|逆序|依序|按顺序)/.test(undo[0] ?? ''))
      return { warning: '多个补偿应用需要明确撤销顺序。请说“失败时依次撤销任务、撤销工单”，或逐阶段选择。' }
    undoNames = split(undo)
    if (undoNames.length !== names.length || !undoNames.every(Boolean))
      return { warning: '请按撤销顺序列出每一项补偿，或在下方逐阶段指定补偿应用。' }
  }
  if (names.length > 3) return { warning: '最多串联三个写入阶段。请拆分需求，或在下方逐阶段选择操作。' }
  return { prefix, clause, names, undoNames, autoUndo, levels, resume, recoverySuffix }
}

// Resolve the whole chain locally. A missing or ambiguous application must
// never turn a multi-stage request into an executable prefix.
export function suggestAfter(goal, apps, request, source) {
  const parsed = actionRequest(goal)
  if (!parsed || parsed.warning) return parsed
  const { names, undoNames, autoUndo, levels, resume } = parsed
  const match = name => {
    const plain = name.replace(/^(?:自动|逐条|依次|逆序|依序|按顺序|执行|调用|再|先|并|补偿)+\s*/, '')
    const list = apps.filter(item => [item.app, item.name].some(key => key === name || key === plain))
    return list.length === 1 ? list[0] : undefined
  }
  const writes = names.map(match)
  // The user describes the undo operations in the order they will run.
  const undos = autoUndo ? writes.map(write => {
    if (!write?.compensate) return
    const inverse = apps.filter(item => item.app === write.compensate)
    if (inverse.length === 1) return inverse[0]
  }) : undoNames.map(match).reverse()
  if (autoUndo && undos.some(item => !item))
    return { warning: '未找到每个写入对应的唯一补偿。请核对文档中的撤销接口、回执与应用名称，再逐阶段确认。' }
  if (writes.some((write, i) => write?.operation && undos[i] && write.compensate !== undos[i].app))
    return { warning: '指定的撤销操作与文档中可核验的补偿关系不一致，请逐阶段核对。' }
  if ([...writes, ...undos].some(app => !app) || writes.some((write, i) =>
      undos[i] && (write.app === undos[i].app || (write.connector && write.connector === undos[i].connector))))
    return { warning: '请使用唯一的文档操作或已发布应用名称、ID。未自动绑定，需逐阶段核对写入与补偿。' }
  const bind = (item, outputs, upstream) => ({ app: item.app, bindings: item.fields.flatMap(f => {
    const field = f.required && writeSource(upstream, item, f, outputs)
    return field ? [{ param: f.name, field }] : []
  }) })
  const [after, ...next] = writes.map((write, i) => ({
    ...bind(write, i ? writes[i - 1].outputs : upstreamFields([request]).map(o => o.alias), i ? writes[i - 1].operation : source),
    ...(undos[i] && { compensate: bind(undos[i], write.outputs, write.operation) }),
  }))
  if (next.length) after.next = next
  if (levels) after.levels = levels
  if (resume !== undefined) after.autoResume = resume
  return { after, title: writes[0].name + '审批' }
}

// Rebuild from a clean, validated plan on every confirmation. Changing an
// answer invalidates the previous candidate. No draft is saved here.
export function askIntent({ node, field, button, goal, plan, ordered, operations, intent, demo, writeApps = [], onChange }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const select = (entries, chosen) => {
    const el = node('select', '', ...entries.map(([key, label]) => new Option(label, String(key))))
    if (chosen !== undefined) el.value = String(chosen)
    return el
  }
  const input = (value = '', maxLength = 120) => Object.assign(node('input'), { value, maxLength, autocomplete: 'off' })
  const steps = [...(plan.steps ?? []), plan.request]
  const loops = streamInputs(steps).flatMap((inputs, i) => inputs.length ? [i] : [])
  const adjacent = steps.flatMap((step, i) => parents(step, i).includes(i - 1) && steps[i - 1].outputs.length ? [i] : [])

  const requested = conditions(goal)
  // The model chooses topics only. Questions and answers stay in Studio.
  const pending = new Set(intent?.ask)
  const needsLimit = pending.has('limit')
  const needsFailure = pending.has('onError')
  const needsCondition = pending.has('condition')
  const needsReview = pending.has('review')
  const retries = /(?:重试|retry)\s*(?:上限|最多|为|设为)?\s*(\d+|一|二|两)?/i.exec(goal)
  const retryCount = /(?:不(?:再|需要|要)?|禁止|无需|取消)重试/.test(goal) ? 0 :
    retries ? Number(({ 一: 1, 二: 2, 两: 2 })[retries[1]] ?? retries[1]) : intent?.retry ?? 0
  const needsRetry = pending.has('retry') || ![0, 1, 2].includes(retryCount)
  const unresolvedStep = needsLimit || needsFailure || needsCondition
  const amount = goal.match(/(?:最多|上限|限制|前|至多|不超过|top|limit)\s*(?:处理|读取|查询|取|为)?\s*(\d+)(?!\d|\s*次)\s*(?:条|个|笔|张|项|行|records?)?/i)?.[1]
  const skip = intent?.onError === 'skip' || !/不(?:要|能)?跳过/.test(goal) &&
    /(?:异常|失败|报错|错误|故障|5\d\d)[^。；]{0,12}(?:跳过|继续)|(?:跳过|忽略)(?:单条|失败|异常|故障|错误)|skip(?: on)? error/i.test(goal)
  const wantsLoop = loopCue.test(goal) || !!amount || !!intent?.eachLimit || skip
  const review = !noReview.test(goal) && (!!intent?.review || reviewCue.test(goal))
  const preferred = adjacent.filter(i => requested.some(r => steps[i - 1].outputs.some(o => matches(o, r.name))))
  if (intent && (!Number.isInteger(intent.step) || !steps[intent.step] ||
      (intent.field !== undefined && !adjacent.includes(intent.step)) ||
      ((intent.eachLimit || intent.onError) && !loops.includes(intent.step)))) throw Error('INVALID_OUTPUT')
  const modelStep = unresolvedStep || intent?.op || intent?.eachLimit || intent?.onError ? intent.step : undefined
  const initial = modelStep ?? preferred.find(i => loops.includes(i)) ?? (wantsLoop ? loops[0] : undefined) ??
    preferred.at(-1) ?? loops[0] ?? adjacent.at(-1)
  const options = [...new Set([...adjacent, ...loops])].sort((a, b) => a - b)
  const target = select(options.map(i => [i, '第 ' + (i + 1) + ' 步 · ' + steps[i].path]), initial)
  const heading = pending.size ? 'AI 需要确认 ' + pending.size + ' 项业务规则' : '请确认业务规则'
  const summary = node('summary', '', heading)
  const panel = node('details', 'ha-intent', summary)
  panel.open = true
  const answers = box('ha-answers')
  const result = node('small', 'ha-rule-result')
  result.setAttribute('role', 'status')
  const suggested = suggestAfter(goal, writeApps, plan.request, ordered.at(-1))
  const reviewTitle = suggested?.title ?? (/工单/.test(goal) && /升级/.test(goal) ? '工单升级审批' : '')
  const title = input(reviewTitle, 60)
  title.placeholder = '例如，订单金额复核'
  const submit = select([...(needsReview ? [['', '请选择处理方式']] : []), ['none', '只返回查询结果'],
    ['review', '员工提交一张应用内审批']], needsReview ? '' : review ? 'review' : 'none')
  const titleField = field('审批标题', title)
  const reviewHelp = hint('员工明确提交、结果非空且未跳过异常时才发起审批。可选文档中的候选操作或已发布写操作，默认只记录审批决定。')
  const choice = { after: suggested?.after }
  const consent = Object.assign(node('input'), { type: 'checkbox' })
  const confirmation = node('label', 'ha-confirm', consent)
  const editor = afterEditor({
    element: node, box, label: field, note: hint, button, apps: writeApps,
    select(name, value, choices, change) {
      const picker = select(Object.entries(choices), value)
      picker.setAttribute('aria-label', name)
      picker.onchange = () => change(picker.value)
      return picker
    },
    changed() { updateActions(); reset() },
  })
  function updateActions() {
    editor.draw(choice, plan.request)
    consent.checked = false
    confirmation.hidden = !choice.after && !suggested
    confirmation.replaceChildren(consent, choice.after
      ? (choice.after.next || choice.after.levels || choice.after.autoResume
        ? '确认 ' + (choice.after.levels ?? 1) + ' 级审批、' + (1 + (choice.after.next?.length ?? 0)) +
          ' 个写入阶段及补偿设置，' + (choice.after.autoResume ? '同意中断后按原单自动恢复' : '中断后人工恢复')
        : choice.after.compensate ? '确认上述写入与补偿设置' : '确认批准后写入，不做失败补偿')
      : '确认仅记录决定，不执行后续写入或补偿')
  }
  const actions = box('hd', editor.panel, confirmation)
  const toggleReview = () => {
    titleField.hidden = reviewHelp.hidden = actions.hidden = submit.value !== 'review'
    if (!actions.hidden) updateActions()
  }
  submit.onchange = toggleReview
  toggleReview()
  const warnings = []
  if (pending.size) {
    const topics = { condition: '筛选条件', limit: '循环上限', onError: '异常处理', review: '是否提交审批', retry: '重试次数' }
    warnings.push('请补充' + [...pending].map(topic => topics[topic]).join('、') + '。回答只用于本地草稿，不会再次发送给模型。')
  }
  if (wantsLoop && !loops.length) warnings.push('当前流程没有由列表驱动的后续请求。请选择详情接口或补充上下游映射，暂不生成循环。')
  if ((requested.length || intent?.field !== undefined) && !adjacent.length)
    warnings.push('未找到可筛选的相邻上游输出。请检查目标或补充字段，暂不生成条件。')
  if (suggested?.warning) warnings.push(suggested.warning)
  else if (!suggested && /级审批|自动恢复|自动续跑/.test(goal))
    warnings.push('请先指定审批后执行的写入应用，再选择审批级数和中断恢复方式。')
  else if (!suggested && /回滚|补偿|自动写入|修改订单|创建工单|发送通知|rollback/i.test(goal))
    warnings.push('如需写入，请先选择员工提交审批，再指定批准后执行的应用和失败补偿。')
  if (needsRetry) warnings.push('请确认重试次数。仅对 GET 的 500、502、503 最多重试两次。')
  if (requested.length > 4) warnings.push('本次仅提取前 4 个条件，请核对或拆分需求。')
  const specified = goal.match(/第\s*(\d+)\s*步[^，,。；;]*重试/)?.[1]
  const retryStep = select(steps.map((s, i) => [i, '第 ' + (i + 1) + ' 步 · ' + s.path]),
    specified ? Number(specified) - 1 : (intent?.retry || pending.has('retry')) ? intent.step : initial ?? steps.length - 1)
  const retry = select([...(needsRetry ? [['', '请选择重试次数']] : []),
    [0, '不重试'], [1, '重试 1 次'], [2, '重试 2 次']], needsRetry ? '' : retryCount)
  const retryPanel = box('', box('ha-pair', field('重试哪一步？', retryStep), field('服务异常时重试几次？', retry)),
    hint('仅 GET 返回 500、502、503 时重试，共享 24 次调用预算。写操作和回执不会自动重发。'))
  retryPanel.hidden = !retries && !intent?.retry && !needsRetry
  let configure
  function render() {
    answers.replaceChildren()
    const i = target.value === '' ? undefined : Number(target.value)
    const proposed = intent?.step === i ? intent : undefined
    const loop = loops.includes(i)
    const previous = adjacent.includes(i) ? steps[i - 1] : undefined
    const columns = previous ? upstreamFields([previous]) : []
    const rules = requested.slice(0, 4).map(r => ({ ...r }))
    if (proposed?.field !== undefined) {
      const alias = previous?.outputs[proposed.field]?.alias
      if (!alias || !columns.some(c => c.alias === alias) || !Object.hasOwn(operators, proposed.op)) throw Error('INVALID_OUTPUT')
      const first = rules[0]
      const compatible = first && matches(previous.outputs[proposed.field], first.name) && first.op === proposed.op
      rules[0] = { ...(compatible ? first : {}), exact: alias, op: proposed.op }
    }
    const askFilter = needsCondition
    const askLimit = needsLimit
    const askFailure = needsFailure
    const conditional = select([...(askFilter ? [['', '请选择是否筛选']] : []), ['off', '全部执行'], ['all', '满足所有条件'], ['any', '满足任一条件']],
      askFilter ? '' : !rules.length ? 'off' : /或者|或是|或|任一/.test(goal) ? 'any' : 'all')
    const filters = box('ha-filter-rows')
    const more = button('添加条件', () => { addRule({}); reset() }, 'compact')
    const rows = []
    const paths = previous ? alternatives(ordered[i], operations) : []
    const fallback = select([['', '跳过这条记录'], ...paths.map(op => [op.step.path, '改查 ' + op.step.path])])
    function addRule(rule) {
      const choices = columns.filter(o => rule.exact ? o.alias === rule.exact : matches(o, rule.name))
      const key = select([['', '请选择字段'], ...columns.map(o => [o.alias, o.alias])], choices.length === 1 ? choices[0].alias : '')
      const op = select(Object.entries(operators), rule.op ?? 'eq')
      const value = input(rule.value, 512)
      value.placeholder = '请输入实际比较值'
      const list = node('datalist')
      list.id = 'ha-codes-' + crypto.randomUUID()
      value.setAttribute('list', list.id)
      function choicesForKey() {
        const values = outputChoices(ordered[i - 1], key.value)
        list.replaceChildren(...values.map(code => new Option(code)))
        return values
      }
      key.onchange = () => { value.value = ''; choicesForKey() }
      const values = choicesForKey()
      if (rule.code && key.value) {
        const exact = values.filter(v => v.toLowerCase() === rule.code)
        value.value = exact.length === 1 ? exact[0] : demo && !values.length ? rule.code : ''
        value.placeholder = '请填写真实状态码'
      }
      const row = { key, op, value }
      const remove = button('移除', () => {
        rows.splice(rows.indexOf(row), 1)
        group.remove()
        if (!rows.length) conditional.value = 'off'
        update()
        reset()
      }, 'compact')
      const group = box('ha-rule', rule.question ? hint(rule.question + (value.value ? ' 请核实建议值。' : '')) : null,
        box('ha-pair', field('第 ' + i + ' 步的字段', key), field('比较方式', op), field('比较值', value), remove), list)
      rows.push(row)
      filters.append(group)
      more.disabled = rows.length >= 4
    }
    const unmatched = field('条件不满足时', fallback, paths.length ? '可选相同服务、参数和响应结构的 GET。' : '')
    function update() {
      const enabled = conditional.value && conditional.value !== 'off'
      if (enabled && !rows.length) addRule({})
      filters.hidden = more.hidden = unmatched.hidden = !enabled
      more.disabled = rows.length >= 4
    }
    if (previous) {
      for (const rule of rules) addRule(rule)
      conditional.onchange = update
      update()
      answers.append(box('ha-pair', field('哪些记录进入第 ' + (i + 1) + ' 步？', conditional), unmatched), filters, more)
    }
    const limit = Object.assign(input(proposed?.eachLimit ?? amount ?? ''), { type: 'number', min: '1', max: '50', step: '1', placeholder: '留空遍历全部' })
    const failure = select([...(askFailure ? [['', '请选择异常策略']] : []),
      ['stop', '停止流程'], ['skip', '跳过这条记录并继续']], askFailure ? '' : skip ? 'skip' : 'stop')
    const scope = select([['', '请选择循环范围'], ['all', '遍历全部'], ['limit', '只取前 N 条']])
    if (askLimit) {
      answers.append(field('处理全部记录还是限制数量？', scope))
      limit.disabled = true
      limit.value = ''
      limit.placeholder = '请先选择循环范围'
      scope.onchange = () => {
        limit.disabled = scope.value !== 'limit'
        limit.placeholder = limit.disabled ? '不限制数量' : '请填写 1 到 50'
        if (limit.disabled) limit.value = ''
      }
    }
    if (loop) answers.append(box('ha-pair', field('循环最多取前几条？', limit), field('遇到 500、502 或 503 怎么办？', failure)),
      hint('先取前 N 条，再判断条件。整条流程最多请求 24 次。其他错误仍停止流程。'))
    configure = candidate => {
      const step = [...(candidate.steps ?? []), candidate.request][i]
      const detail = []
      if ((needsCondition && !previous) || ((needsLimit || needsFailure) && !loop))
        throw Error('当前步骤不支持待确认的业务规则，请选择具备相应依赖的步骤。')
      if (askFilter && !conditional.value) throw Error('请选择是否筛选记录。')
      if (askLimit && (!scope.value || (scope.value === 'limit' && !limit.value))) throw Error('请选择循环范围并确认条数。')
      if (askFailure && !failure.value) throw Error('请选择单条服务异常时的处理方式。')
      if (previous && conditional.value !== 'off') {
        const clauses = rows.map(({ key, op, value }) => {
          if (!key.value) throw Error('请指定条件字段。')
          if (!value.value.trim() || /[\p{Cc}\p{Surrogate}]/u.test(value.value)) throw Error('请填写实际比较值。')
          if (['gt', 'gte', 'lt', 'lte'].includes(op.value) &&
              (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value.value) || Math.abs(Number(value.value)) > Number.MAX_SAFE_INTEGER))
            throw Error('大小比较请填写十进制数值。')
          return { field: key.value, op: op.value, value: value.value }
        })
        const [first, ...extra] = clauses
        step.when = { ...first, ...(extra.length && { mode: conditional.value, extra }), ...(fallback.value && { otherwise: fallback.value }) }
        detail.push(clauses.map(c => c.field + ' ' + operators[c.op] + ' ' + c.value).join(conditional.value === 'all' ? ' 且 ' : ' 或 '))
        if (fallback.value) detail.push('否则改查 ' + fallback.value)
      }
      if (loop) {
        if (!limit.checkValidity()) throw Error('循环上限须为 1 至 50 的整数。')
        if (limit.value !== '') step.eachLimit = Number(limit.value)
        if (failure.value === 'skip') step.onError = 'skip'
        detail.push(limit.value ? '前 ' + limit.value + ' 条' : '逐条执行', step.onError ? '服务异常跳过' : '出错停止')
      }
      return detail.length ? ['第 ' + (i + 1) + ' 步', ...detail] : []
    }
  }

  function reset() {
    onChange(null)
    summary.textContent = heading
    result.textContent = ''
  }
  const confirm = button('确认规则', () => {
    try {
      const candidate = structuredClone(plan)
      const parts = configure(candidate)
      if (!retryPanel.hidden) {
        if (!retry.value || !retryStep.value) throw Error('请选择重试步骤及次数。')
        if (Number(retry.value)) {
          const target = [...(candidate.steps ?? []), candidate.request][Number(retryStep.value)]
          target.retry = Number(retry.value)
          parts.push('第 ' + (Number(retryStep.value) + 1) + ' 步重试 ' + retry.value + ' 次')
        }
      }
      if (!submit.value) throw Error('请选择是否提交人工审批。')
      if (submit.value === 'review') {
        const label = title.value.trim()
        if (!/^[\p{Script=Han}A-Za-z0-9 _，、·（）()-]{1,60}$/u.test(label) || !/[\p{Script=Han}A-Za-z]/u.test(label) ||
            /密码|密钥|口令|凭证|令牌|凭据|秘钥|验证码|bearer|basic\s|sk[-_]|gh[pousr]_|[a-z\d_-]{32,}|\d{6}/i.test(label) ||
            /password|passwd|passphrase|secret|apikey|accesskey|privatekey|token|credential|authentication|authorization|cookie|sessionid|^auth$|pwd(?:id|hash|key|value)?$/i.test(label.replace(/[ _-]/g, '')))
          throw Error('请填写简短审批标题，勿包含地址、个人信息或凭据。')
        candidate.review = { label }
        parts.push('提交' + label)
        validateAfter(choice.after, candidate.request, writeApps)
        if (!confirmation.hidden && !consent.checked) throw Error('请先核对并勾选确认审批后的处理方式。')
        if (choice.after) {
          candidate.review.after = structuredClone(choice.after)
          const stages = [choice.after, ...(choice.after.next ?? [])]
          parts.push((choice.after.levels ?? 1) + ' 级审批', ...stages.map(s =>
            s.app + (s.compensate ? '（失败补偿 ' + s.compensate.app + '）' : '（不补偿）')),
            choice.after.autoResume ? '自动恢复' : '人工恢复')
        }
      } else parts.push('只读查询')
      summary.textContent = '已确认 · ' + parts.join(' · ')
      result.textContent = ''
      panel.open = false
      onChange(candidate)
    } catch (error) {
      reset()
      result.textContent = error.message
    }
  }, 'compact')
  target.onchange = render
  panel.oninput = panel.onchange = reset
  panel.append(...[summary, ...warnings.map(s => node('small', 'ha-warning', s)),
    options.length ? field('在哪一步应用业务规则？', target) : null,
    answers, retryPanel, box('ha-pair', field('查询完成后怎么办？', submit), titleField), reviewHelp, actions,
    box('ha-line', result, confirm)].filter(Boolean))
  render()
  return panel
}
