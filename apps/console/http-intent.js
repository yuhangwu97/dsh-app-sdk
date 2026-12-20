import { parents, streamInputs, upstreamFields } from './http-canvas.js'
import { outputChoices, sameService } from './http-planner.js'

export const exampleGoal = '并行查询客户和权益，逐条读取未关闭的工单，最多处理 10 条，服务异常时跳过该条，提交升级审批'
const loopCue = /逐一|逐条|逐笔|逐个|每(?:一)?[条个笔张]|循环|遍历|依次|批量|for each|\beach\b/i
const reviewCue = /审批|审核|复核|人工确认|approve|approval|review/i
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

// Rebuild from a clean, validated plan on every confirmation. Changing an
// answer invalidates the previous candidate. No draft is saved here.
export function askIntent({ node, field, button, goal, plan, ordered, operations, intent, demo, onChange }) {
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
  const unresolvedStep = needsLimit || needsFailure || needsCondition
  const amount = goal.match(/(?:最多|上限|限制|前|至多|不超过|top|limit)\s*(?:处理|读取|查询|取|为)?\s*(\d+)\s*(?:条|个|笔|张|项|行|records?)?/i)?.[1]
  const skip = intent?.onError === 'skip' || !/不(?:要|能)?跳过/.test(goal) &&
    /(?:异常|失败|报错|错误|故障|5\d\d)[^。；]{0,12}(?:跳过|继续)|(?:跳过|忽略)(?:单条|失败|异常|故障|错误)|skip(?: on)? error/i.test(goal)
  const wantsLoop = loopCue.test(goal) || !!amount || !!intent?.eachLimit || skip
  const review = !!intent?.review || reviewCue.test(goal) && !/无需审批|不(?:需要|用|要)?(?:发起|提交)?(?:审批|复核|审核)/.test(goal)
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
  const reviewTitle = /工单/.test(goal) && /升级/.test(goal) ? '工单升级审批' : ''
  const title = input(reviewTitle, 60)
  title.placeholder = '例如，订单金额复核'
  const submit = select([...(needsReview ? [['', '请选择处理方式']] : []), ['none', '只返回查询结果'],
    ['review', '员工提交一张应用内审批']], needsReview ? '' : review ? 'review' : 'none')
  const titleField = field('审批标题', title)
  const reviewHelp = hint('员工明确提交、结果非空且未跳过异常时才发起审批。审批通过不会写入外部系统。')
  const toggleReview = () => { titleField.hidden = reviewHelp.hidden = submit.value !== 'review' }
  submit.onchange = toggleReview
  toggleReview()
  const warnings = []
  if (pending.size) {
    const topics = { condition: '筛选条件', limit: '循环上限', onError: '异常处理', review: '是否提交审批' }
    warnings.push('请补充' + [...pending].map(topic => topics[topic]).join('、') + '。回答只用于本地草稿，不会再次发送给模型。')
  }
  if (wantsLoop && !loops.length) warnings.push('当前流程没有由列表驱动的后续请求。请选择详情接口或补充上下游映射，暂不生成循环。')
  if ((requested.length || intent?.field !== undefined) && !adjacent.length)
    warnings.push('未找到可筛选的相邻上游输出。请检查目标或补充字段，暂不生成条件。')
  if (/重试|回滚|补偿|自动写入|修改订单|创建工单|发送通知|retry|rollback/i.test(goal))
    warnings.push('此处只生成只读请求和应用内审批。重试、外部写入及通知须另行配置。')
  if (requested.length > 4) warnings.push('本次仅提取前 4 个条件，请核对或拆分需求。')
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
      if (!submit.value) throw Error('请选择是否提交人工审批。')
      if (submit.value === 'review') {
        const label = title.value.trim()
        if (!/^[\p{Script=Han}A-Za-z0-9 _，、·（）()-]{1,60}$/u.test(label) || !/[\p{Script=Han}A-Za-z]/u.test(label) ||
            /密码|密钥|口令|凭证|令牌|凭据|秘钥|验证码|bearer|basic\s|sk[-_]|gh[pousr]_|[a-z\d_-]{32,}|\d{6}/i.test(label) ||
            /password|passwd|passphrase|secret|apikey|accesskey|privatekey|token|credential|authentication|authorization|cookie|sessionid|^auth$|pwd(?:id|hash|key|value)?$/i.test(label.replace(/[ _-]/g, '')))
          throw Error('请填写简短审批标题，勿包含地址、个人信息或凭据。')
        candidate.review = { label }
        parts.push('提交' + label)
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
    answers, box('ha-pair', field('查询完成后怎么办？', submit), titleField), reviewHelp,
    box('ha-line', result, confirm)].filter(Boolean))
  render()
  return panel
}
