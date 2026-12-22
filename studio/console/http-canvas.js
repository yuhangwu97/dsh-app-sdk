import { identity, safePart } from './http-import.js'

// Both the canvas and the form edit the same plan. Only wire references use 1-based steps.
const stepNumber = i => String(i + 1).padStart(2, '0')
const shortPath = path => path.split('/').filter(p => p && !p.startsWith('{')).at(-1) || path || '待配置'
const signs = { eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' }
const bindingName = p => p.in === 'header' ? p.name.replace(/^x-(?:business|app)-/i, '') : p.name
const business = (name, owner) => safePart(name) && !identity(name, owner) &&
  !/^(idempotencykey|runid)$/i.test(name.replace(/[_-]/g, ''))

export const sourceIndex = (param, index) => (param.sourceStep ?? index) - 1
export function parents(step, index) {
  const ids = step.params.filter(p => p.from === 'previous' && p.value).map(p => sourceIndex(p, index))
  if (step.when?.field) ids.push(index - 1)
  return [...new Set(ids)].filter(n => Number.isInteger(n) && n >= 0 && n < index).sort((a, b) => a - b)
}

// An intermediate detail lookup still carries its input list downstream.
// Use the actual edges, not the position of a list elsewhere in the plan.
export function streamInputs(chain) {
  const multiple = []
  return chain.map((step, i) => {
    const inputs = parents(step, i).filter(id => multiple[id])
    multiple.push(step.list || inputs.length > 0)
    return inputs
  })
}

export function upstreamFields(upstream, systems) {
  return upstream.flatMap((step, i) => step.outputs
    .filter(o => business(o.alias, step.owner) && !identity(o.field, step.owner))
    .map(({ field, alias }) => ({
      index: i, field, alias,
      label: '第 ' + (i + 1) + ' 步 · ' + alias + (field !== alias ? ' ← ' + field : '') +
        (step.list ? '（逐项）' : '') + (systems ? ' · ' + (systems[step.service ?? ''] ?? '未知系统') : ''),
    })))
}

export function bindOutput(step, row, target, output) {
  delete row.sourceStep
  row.value = output?.alias ?? ''
  if (output && output.index !== target - 1) row.sourceStep = output.index + 1
  row.from = 'previous'
  row.required = true
  delete step.independent
}

export function outputOptions(options, outputs, row, target) {
  let current = ''
  for (const [j, output] of outputs.entries()) {
    options['out' + j] = output.label
    if (output.index === sourceIndex(row, target) && output.alias === row.value) current = 'out' + j
  }
  if (row.from !== 'previous') return 'input'
  if (row.value && !current) options.unset = row.value + '（来源已失效，请重新选择）'
  return current || (row.value ? 'unset' : '')
}

function svg(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  return el
}

// Level layout for up to six requests. Long edges have their own lanes above
// the cards, so a reference that skips a step cannot appear to pass through it.
function layout(board, nodes, edges, incoming, review, actions) {
  const levels = [], groups = []
  for (const [i, ids] of incoming.entries()) {
    const level = ids.length ? 1 + Math.max(...ids.map(n => levels[n])) : 0
    levels[i] = level
    groups[level] ??= []
    groups[level].push(i)
  }
  // Keep a standalone decision below its request. With follow-up writes,
  // put all approval actions on their own row, outside the draggable GETs.
  const terminal = !actions.length && review
  if (terminal) groups[levels.at(-1)].push(nodes.length)
  const width = 218, height = 110, gap = 130, row = 132
  const positions = []
  const arcs = edges.filter(e => levels[e.to] > levels[e.from] + 1)
  const margin = arcs.length * 48
  const connections = groups.map((_, col) => edges.filter(e => levels[e.from] === col && levels[e.to] === col + 1))
  const band = Math.max(...groups.map(group => group.length * row), ...connections.map(paths => paths.length * 48))
  const queryWidth = groups.length * (width + gap) - gap
  const compact = actions.length === 3
  const actionGap = compact ? 62 : 84, actionHeight = 78, cardWidth = compact ? 182 : width
  const actionWidth = actions.length ? cardWidth + actions.length * (cardWidth + actionGap) : 0
  const total = Math.max(queryWidth, actionWidth)
  const undoRow = actions.some(a => a.undo) ? actionHeight + 36 : 0
  const boardHeight = margin + band + (actions.length ? actionHeight + 42 + undoRow : 0)
  board.style.width = total + 'px'
  board.style.height = boardHeight + 'px'
  const wires = svg('svg', { width: total, height: boardHeight, 'aria-hidden': 'true' })
  board.append(wires)
  for (const [col, group] of groups.entries()) {
    for (const [index, i] of group.entries()) {
      const x = (total - queryWidth) / 2 + col * (width + gap), y = margin + (index + .5) * band / group.length
      positions[i] = { x, y }
      const card = nodes[i]?.card ?? terminal
      const h = card === terminal ? actionHeight : height
      Object.assign(card.style, { left: x + 'px', top: (y - h / 2) + 'px', width: width + 'px', height: h + 'px' })
      board.append(card)
    }
  }
  if (terminal) {
    const { x, y } = positions.at(-1)
    const center = x + width / 2, start = positions.at(-2).y + height / 2, end = y - actionHeight / 2
    wires.append(svg('path', { d: 'M' + center + ',' + start + ' V' + end, class: 'hd-review-wire' }),
      svg('path', { d: 'M' + center + ',' + end + ' l-4,-7 h8 Z', class: 'hd-review-arrow' }))
  }
  if (actions.length) {
    const last = positions.at(-1)
    const left = (total - actionWidth) / 2, top = margin + band + 35
    const center = left + cardWidth / 2
    wires.append(svg('path', {
      d: 'M' + (last.x + width / 2) + ',' + (last.y + height / 2) + ' V' + (top - 22) + ' H' + center + ' V' + top,
      class: 'hd-review-wire',
    }), svg('path', { d: 'M' + center + ',' + top + ' l-4,-7 h8 Z', class: 'hd-review-arrow' }))
    function place(card, x, y) {
      Object.assign(card.style, { left: x + 'px', top: y + 'px', width: cardWidth + 'px', height: actionHeight + 'px' })
      board.append(card)
    }
    function wire(x, y, end, bottom, label, undo) {
      const link = svg('g', { class: undo ? 'hd-failure-link' : 'hd-approve-link' })
      const down = bottom !== y
      const text = svg('text', { x: (x + end) / 2 + (down ? 10 : 0), y: (y + bottom) / 2 + (down ? 4 : -7),
        'text-anchor': down ? 'start' : 'middle', fill: 'currentColor' })
      text.textContent = label
      const arrow = down ? ' l-4,-7 h8 Z' : end < x ? ' l7,-4 v8 Z' : ' l-7,-4 v8 Z'
      link.append(svg('path', { d: 'M' + x + ',' + y + ' L' + end + ',' + bottom, stroke: 'currentColor', 'stroke-width': 2 }),
        svg('path', { d: 'M' + end + ',' + bottom + arrow, fill: 'currentColor' }), text)
      wires.append(link)
    }
    place(review, left, top)
    const y = top + actionHeight / 2
    const bottom = top + actionHeight + 36
    let previousUndo
    for (const [i, { write, undo }] of actions.entries()) {
      const x = left + (i + 1) * (cardWidth + actionGap)
      place(write, x, top)
      wire(x - actionGap, y, x, y, i === 0 ? '终审通过' : '成功回执', false)
      if (!undo) continue
      place(undo, x, bottom)
      const middle = x + cardWidth / 2
      wire(middle, top + actionHeight, middle, bottom, '明确失败时', true)
      if (previousUndo !== undefined) {
        const line = bottom + actionHeight / 2
        wire(x, line, previousUndo + cardWidth, line, '逆序', true)
      }
      previousUndo = x
    }
  }
  for (const edge of edges) {
    const { from, to, control } = edge
    const siblings = edges.filter(e => e.from === from)
    const offset = (list, n) => 56 * ((list.indexOf(n) + 1) / (list.length + 1) - .5)
    const x = positions[from].x + width, y = positions[from].y + offset(siblings, edge)
    const end = positions[to].x, ty = positions[to].y + offset(incoming[to], from)
    const center = (x + end) / 2
    let path, top
    const arc = arcs.indexOf(edge)
    if (arc !== -1) {
      top = arc * 48 + 24
      const lane = 12 + 3 * arc
      path = 'M' + x + ',' + y + ' h' + lane + ' V' + top + ' H' + (end - lane) + ' V' + ty + ' H' + end
    } else {
      const peers = connections[levels[from]]
        .sort((a, b) => positions[a.from].y - positions[b.from].y || positions[a.to].y - positions[b.to].y)
      top = margin + (peers.indexOf(edge) + .5) * band / peers.length
      path = 'M' + x + ',' + y + ' C' + (x + 18) + ',' + y + ' ' + (x + 12) + ',' + top + ' ' + center + ',' + top +
        ' S' + (end - 18) + ',' + ty + ' ' + end + ',' + ty
    }
    const line = svg('g', {})
    line.append(svg('path', { d: path, class: 'hd-stroke' }),
      svg('path', { d: path, class: 'hd-hit' }),
      svg('circle', { cx: x, cy: y, r: 3 }),
      svg('path', { d: 'M' + end + ',' + ty + ' l-7,-4 v8 Z', fill: 'currentColor' }))
    line.addEventListener('click', () => control.click())
    wires.append(line)
    edge.line = line
    Object.assign(control.style, { left: center + 'px', top: top + 'px' })
    board.append(control)
  }
}


export function httpCanvas({ element, box, button, note, select, sections, operators, systems,
  onSelect, onMove, onLink, onReview, writeApps }) {
  const canvas = box('hd-outline')
  canvas.setAttribute('role', 'group')
  canvas.setAttribute('aria-label', '接口流程画布')
  const inspector = box('hd-inspector')
  const guide = note('')
  const panel = box('hd-stack', canvas, guide, inspector)
  const span = (cls, value = '') => element('span', cls, value)
  const reviewTitle = element('strong', 'hd-review-title')
  const reviewCard = button('', () => onReview(), 'hd-review-node')
  const reviewKind = span('hd-review-kind'), reviewNote = span('hd-review-note')
  reviewCard.append(reviewKind, reviewTitle, reviewNote)
  function actionNode(type, index) {
    const card = button('', () => onReview(type, index), 'hd-review-node hd-' + type + '-node')
    const title = element('strong', 'hd-review-title')
    const kind = span('hd-review-kind'), info = span('hd-review-note')
    card.append(kind, title, info)
    return {
      card,
      update(stage, expanded) {
        const write = type === 'after'
        const action = write ? stage : stage.compensate
        const item = writeApps.find(entry => entry.app === action.app)
        const label = write ? '写入' + (stage.compensate ? '' : ' · 无补偿') : '补偿已成功记录'
        kind.textContent = '阶段 ' + (index + 1) + ' · ' + label
        title.textContent = item ? item.name : (action.app || '待绑定写操作')
        const mappings = action.bindings.map(b => b.field + ' → ' + b.param).join('、')
        info.textContent = item ? item.method + ' · ' + (mappings || '无额外输入') : '请选择已发布应用'
        card.title = kind.textContent + ' · ' + (item ? item.name + '（' + item.app + '）' : '待配置') +
          (mappings ? ' · ' + mappings : '')
        card.setAttribute('aria-expanded', String(expanded))
      },
    }
  }
  const actions = Array.from({ length: 3 }, (_, i) => ({
    write: actionNode('after', i), undo: actionNode('compensate', i),
  }))
  let nodes = [], edges = [], order = [], moving
  let linkState, topology

  function cancelDrag() {
    moving = undefined
    for (const { card } of nodes) card.classList.remove('hd-moving', 'hd-target')
  }

  function node(i, draggable) {
    const card = button('', () => onSelect(i, false), 'hd-node')
    const system = span('hd-system')
    const title = element('strong', 'hd-caption')
    const shape = span('hd-shape')
    const meta = span('hd-counts')
    const condition = span('hd-rule')
    const head = span('hd-head')
    head.append(span('hd-ordinal', stepNumber(i)), system, shape)
    card.append(head, title, meta, condition)
    if (draggable) {
      card.draggable = true
      card.ondragstart = event => {
        moving = i
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', stepNumber(i))
        card.classList.add('hd-moving')
      }
      card.ondragover = event => {
        if (moving === undefined || moving === i) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        card.classList.add('hd-target')
      }
      card.ondragleave = event => {
        if (!card.contains(event.relatedTarget)) card.classList.remove('hd-target')
      }
      card.ondrop = event => {
        if (moving === undefined || moving === i) return
        event.preventDefault()
        const from = moving
        cancelDrag()
        onMove(from, i)
      }
      card.ondragend = cancelDrag
    }
    return { card, system, title, shape, meta, condition }
  }

  function edge(from, to) {
    const key = from + '-' + to
    const control = button('', () => onSelect(to, key), 'hd-edge')
    const source = span('hd-edge-name')
    const target = span('hd-edge-end')
    control.append(source, span('hd-wire'), target)
    return { from, to, key, control, source, target }
  }

  function bindings(chain, i, linking) {
    const step = chain[i]
    const outputs = upstreamFields(chain.slice(0, i), systems)
    const params = step.params.filter(p => ['input', 'previous'].includes(p.from) &&
      business(bindingName(p), step.owner))
    const key = JSON.stringify([i, linking, outputs, params.map(p => [p.in, p.name, p.type, p.from, p.value, p.sourceStep])])
    if (linkState === key) return
    linkState = key
    const caption = '第 ' + (i + 1) + ' 步 · 上游参数映射'
    const close = button('收起映射', () => onSelect(i, false), 'hd-action')
    inspector.replaceChildren(box('hd-row', element('strong', '', caption), close),
      note('按步骤选择上游业务字段，可同时引用多个系统。列表会逐项传入，执行条件只读上一步。'))
    if (!params.length) inspector.append(note('本步暂无可绑定的业务输入，请先添加参数或使用执行条件。'))
    if (!outputs.length) inspector.append(note('请先在上游请求的响应映射中添加有效的业务输出别名。'))
    for (const p of params) {
      const name = sections[p.in] + ' · ' + p.name + ' (' + p.type + ')'
      const options = { input: '员工填写' + (p.from === 'input' && p.value ? ' · ' + p.value : ''), '': '请选择有效的上游字段' }
      const current = outputOptions(options, outputs, p, i)
      const source = select('绑定到第 ' + (i + 1) + ' 步 ' + name, current, options, value => {
        if (!value || value === 'unset') return
        onLink(i, p, value === 'input' ? undefined : outputs[Number(value.slice(3))])
        inspector.querySelectorAll('select')[params.indexOf(p)]?.focus({ preventScroll: true })
      })
      source.options[1].disabled = true
      if (options.unset) source.lastChild.disabled = true
      const row = box('hd-binding', source, span('hd-direction', '→'), element('code', '', name))
      row.classList.toggle('hd-linked', p.from === 'previous' && linking === sourceIndex(p, i) + '-' + i)
      inspector.append(row)
    }
  }

  // Update text in place. Replacing a focused node on input blur can swallow the click.
  function draw(chain, active, linking, invalid, review, editingReview) {
    const incoming = chain.map(parents)
    const streams = streamInputs(chain)
    const stages = review?.after ? [review.after, ...(review.after.next ?? [])] : []
    const signature = JSON.stringify([incoming, !!review, stages.map(stage => !!stage.compensate)])
    const linear = !review && incoming.slice(1).every((ids, i) => ids.length === 1 && ids[0] === i)
    if (topology !== signature || chain.some((step, i) => order[i] !== step)) {
      topology = signature
      order = chain.slice()
      linkState = undefined
      nodes = chain.map((_, i) => node(i, chain.length > 1))
      edges = incoming.flatMap((ids, to) => ids.map(from => edge(from, to)))
      canvas.classList.toggle('hd-graph', !linear)
      canvas.classList.toggle('hd-staged', stages.length > 0)
      if (linear) canvas.replaceChildren(...nodes.flatMap(({ card }, i) => i ? [edges[i - 1].control, card] : [card]))
      else {
        const board = box('hd-board')
        const cards = stages.map((stage, i) => ({
          write: actions[i].write.card, undo: stage.compensate && actions[i].undo.card,
        }))
        layout(board, nodes, edges, incoming, review && reviewCard, cards)
        canvas.replaceChildren(board)
      }
    }
    if (review) {
      reviewTitle.textContent = review.label || '请填写审批标题'
      reviewKind.textContent = review.after ? (review.after.levels ?? 1) + ' 级审批 · 管理员终审' : '人工审批 · 结果非空且无异常'
      reviewNote.textContent = !review.after ? '只记录决定' : review.after.autoResume ? '中断后自动恢复' : '中断后人工恢复'
      reviewCard.title = '编辑审批 · ' + reviewTitle.textContent
      reviewCard.setAttribute('aria-expanded', String(editingReview))
      for (const [i, stage] of stages.entries()) {
        actions[i].write.update(stage, editingReview)
        if (stage.compensate) actions[i].undo.update(stage, editingReview)
      }
    }
    guide.textContent = (chain.length > 1 ? '点选节点配置请求，点击连线调整字段。可拖动排序。' +
      (linear ? '' : '同列查询可并行，蓝线跨系统。') : '') + (review?.after ?
        '点击审批或操作节点编辑。绿线按阶段执行，红色虚线表示明确失败后的逆序补偿。' : review ? '当前只记录审批决定，点选审批节点可配置后续写入。' : '')
    for (const [i, step] of chain.entries()) {
      const { card, system, title, shape, meta, condition } = nodes[i]
      const service = systems[step.service ?? ''] ?? '未知系统'
      const rule = step.when
      const branch = !rule ? '' : rule.otherwise === undefined ? '过滤' : '分支'
      system.textContent = service
      system.title = service
      const kind = step.independent ? '独立起点 · ' : incoming[i].length > 1 ? '汇合 · ' : ''
      const loop = streams[i].length > 0
      shape.textContent = kind + (loop ? '循环' + (step.eachLimit ? ' · 前 ' + step.eachLimit + ' 条' : '') :
        step.list ? '列表' : step.method === 'GET' ? '单条' : '审批')
      title.textContent = step.method + '  ' + shortPath(step.path)
      const fields = step.params.length + ' 个参数  ·  ' + step.outputs.length + ' 个输出'
      const retry = step.retry ? '重试 ' + step.retry + ' 次 · ' : ''
      meta.textContent = retry + (loop ? (step.onError === 'skip' ? '服务异常跳过当条' : '失败停止') : fields) +
        (invalid === i ? '  ·  待修正' : '')
      meta.title = fields + (step.retry || step.onError ? ' · 仅 500 / 502 / 503 可重试或跳过' : '')
      condition.hidden = !rule
      const clauses = rule ? [rule, ...(rule.extra ?? [])] : []
      const comparisons = clauses.map(c => (c.field || '待选择') + ' ' + (signs[c.op] ?? operators[c.op]) + ' ' + (c.value || '待填写'))
      const summary = clauses.length > 1 ? clauses.length + ' 项' + (rule.mode === 'any' ? '任一满足' : '全部满足') : comparisons[0]
      condition.textContent = rule ? branch + ' · ' + summary +
        (rule.otherwise === undefined ? '' : ' · 否则 ' + shortPath(rule.otherwise)) : ''
      condition.title = rule ? comparisons.join(rule.mode === 'any' ? ' 或 ' : ' 且 ') +
        (rule.otherwise === undefined ? ' · 否则跳过' : ' · 否则 ' + rule.otherwise) : ''
      card.title = step.method + ' ' + step.path
      card.setAttribute('aria-label', '第 ' + (i + 1) + ' 步 ' + service + ' ' + card.title + ' · ' + shape.textContent +
        (rule ? ' · ' + condition.textContent : '') + ' · ' + meta.textContent)
      card.setAttribute('aria-pressed', String(active === i))
      card.classList.toggle('hd-invalid', invalid === i)
      card.classList.toggle('hd-secondary', !!step.service)
    }
    for (const { from, to, key, control, source, target, line } of edges) {
      const step = chain[to]
      const rule = from === to - 1 && step.when?.field && step.when
      const refs = step.params.filter(p => p.from === 'previous' && p.value && sourceIndex(p, to) === from)
      const first = refs[0]
      const missing = alias => !chain[from].outputs.some(o => o.alias && o.alias === alias)
      const clauses = rule ? [rule, ...(rule.extra ?? [])] : []
      const broken = refs.some(p => missing(p.value)) || clauses.some(c => missing(c.field))
      source.textContent = (first?.value || rule?.field || '待绑定') + (refs.length > 1 ? ' +' + (refs.length - 1) : '')
      target.textContent = linear ? (first ? sections[first.in] + '.' + first.name : '执行条件') :
        stepNumber(from) + ' → ' + stepNumber(to)
      const transfers = refs.map(p => (p.value || '待选择') + ' → ' + sections[p.in] + '.' + p.name)
      for (const clause of clauses) transfers.push('条件 · ' + (clause.field || '待选择'))
      control.title = '第 ' + (from + 1) + ' 步到第 ' + (to + 1) + ' 步的映射 · ' + transfers.join('\n')
      control.setAttribute('aria-label', '编辑' + control.title)
      control.setAttribute('aria-expanded', String(active === to && linking === key))
      control.classList.toggle('hd-cross', chain[from].service !== step.service)
      control.classList.toggle('hd-broken', broken)
      if (line) line.setAttribute('class', control.className.replace('hd-edge', 'hd-line') + (linking === key ? ' hd-active' : ''))
    }
    inspector.hidden = !linking
    if (linking) bindings(chain, active, linking)
    else {
      linkState = undefined
      inspector.replaceChildren()
    }
  }
  function focus(i, linking) {
    const target = edges.find(e => e.key === linking)?.control ?? nodes[i].card
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  return { panel, draw, focus }
}
