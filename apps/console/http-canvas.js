import { identity, safePart } from './http-import.js'

// Render the executor's ordered steps directly. An edge always connects adjacent
// steps and edits their existing parameter model, with no second graph to persist.
const stepNumber = i => String(i + 1).padStart(2, '0')
const shortPath = path => path.split('/').filter(p => p && !p.startsWith('{')).at(-1) || path || '待配置'
const bindingName = p => p.in === 'header' ? p.name.replace(/^x-(?:business|app)-/i, '') : p.name
const business = (name, owner) => safePart(name) && !identity(name, owner) &&
  !/^(idempotencykey|runid)$/i.test(name.replace(/[_-]/g, ''))

export function httpCanvas({ element, box, button, note, select, sections, operators, systems,
  onSelect, onMove, onLink }) {
  const canvas = box('hd-outline')
  canvas.setAttribute('role', 'group')
  canvas.setAttribute('aria-label', '接口流程画布')
  const inspector = box('hd-inspector')
  const guide = note('')
  const panel = box('hd-stack', canvas, guide, inspector)
  const span = (cls, value = '') => element('span', cls, value)
  let nodes = [], edges = [], order = [], moving
  let linkState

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

  function edge(i) {
    const control = button('', () => onSelect(i, true), 'hd-edge')
    const source = span('hd-edge-name')
    const target = span('hd-edge-end')
    control.append(source, span('hd-wire'), target)
    return { control, source, target }
  }

  function bindings(chain, i) {
    const step = chain[i], previous = chain[i - 1]
    const outputs = previous.outputs.filter(o => business(o.alias, previous.owner))
    const params = step.params.filter(p => ['input', 'previous'].includes(p.from) &&
      business(bindingName(p), step.owner))
    const key = JSON.stringify([i, previous.list, previous.service, step.service,
      outputs.map(o => [o.alias, o.field, o.transform]), params.map(p => [p.in, p.name, p.type, p.from, p.value])])
    if (linkState === key) return
    linkState = key
    const caption = '第 ' + i + ' 步输出 → 第 ' + (i + 1) + ' 步参数'
    const close = button('收起映射', () => onSelect(i, false), 'hd-action')
    inspector.replaceChildren(box('hd-row', element('strong', '', caption), close),
      note((previous.list ? '对每条记录逐一传入。' : '') + '仅可引用已选业务字段。变更立即反映到下方请求配置。'))
    if (!params.length) inspector.append(note('本步暂无可绑定的业务输入，请先添加参数或使用执行条件。'))
    if (!outputs.length) inspector.append(note('请先在第 ' + i + ' 步响应映射中添加有效的业务输出别名。'))
    for (const p of params) {
      const name = sections[p.in] + ' · ' + p.name + ' (' + p.type + ')'
      const current = p.from === 'previous' ? outputs.findIndex(o => o.alias === p.value) : -1
      const options = { input: '员工填写' + (p.from === 'input' && p.value ? ' · ' + p.value : '') }
      for (const [j, o] of outputs.entries())
        options['out' + j] = o.alias + (o.alias !== o.field ? ' ← ' + o.field : '')
      if (p.from === 'previous' && current < 0) options.unset = '请选择有效的前置字段'
      const source = select('绑定到第 ' + (i + 1) + ' 步 ' + name,
        current >= 0 ? 'out' + current : p.from === 'input' ? 'input' : 'unset', options, value => {
          if (value === 'unset') return
          onLink(i, p, value === 'input' ? undefined : outputs[Number(value.slice(3))].alias)
          inspector.querySelectorAll('select')[params.indexOf(p)]?.focus({ preventScroll: true })
        })
      if (options.unset) source.lastChild.disabled = true
      inspector.append(box('hd-binding', source, span('hd-direction', '→'), element('code', '', name)))
    }
  }

  // Update text in place. Replacing a focused node on input blur can swallow the click.
  function draw(chain, active, linking, invalid) {
    if (chain.length !== order.length || chain.some((step, i) => order[i] !== step)) {
      order = chain.slice()
      linkState = undefined
      nodes = chain.map((_, i) => node(i, chain.length > 1))
      edges = chain.map((_, i) => i && edge(i))
      canvas.replaceChildren(...nodes.flatMap(({ card }, i) => i ? [edges[i].control, card] : [card]))
    }
    guide.textContent = chain.length > 1 ? '选择节点配置请求，点击连线调整字段映射。可拖动节点或使用前移、后移调整执行顺序。' : ''
    for (const [i, step] of chain.entries()) {
      const { card, system, title, shape, meta, condition } = nodes[i]
      const service = systems[step.service ?? ''] ?? '未知系统'
      const rule = step.when
      const branch = !rule ? '' : rule.otherwise === undefined ? '过滤' : '分支'
      system.textContent = service
      system.title = service
      shape.textContent = step.list ? (i === chain.length - 1 ? '列表' : '逐项') : step.method === 'GET' ? '单条' : '审批'
      title.textContent = step.method + '  ' + shortPath(step.path)
      meta.textContent = step.params.length + ' 个参数  ·  ' + step.outputs.length + ' 个输出' + (invalid === i ? '  ·  待修正' : '')
      condition.hidden = !rule
      condition.textContent = rule ? branch + ' · ' + (rule.field || '待选择') + ' ' + operators[rule.op] +
        (rule.otherwise === undefined ? ' · 不匹配则跳过' : ' · 否则 ' + shortPath(rule.otherwise)) : ''
      condition.title = condition.textContent
      card.title = step.method + ' ' + step.path
      card.setAttribute('aria-label', '第 ' + (i + 1) + ' 步 ' + service + ' ' + card.title + (branch ? ' · ' + branch : ''))
      card.setAttribute('aria-pressed', String(active === i))
      card.classList.toggle('hd-invalid', invalid === i)
      card.classList.toggle('hd-secondary', !!step.service)
      if (!i) continue
      const { source, target, control } = edges[i]
      const from = step.params.filter(p => p.from === 'previous')
      const first = from[0]
      const missing = from.some(p => !chain[i - 1].outputs.some(o => o.alias && o.alias === p.value)) ||
        (!!rule && !chain[i - 1].outputs.some(o => o.alias && o.alias === rule.field))
      const broken = missing || (!first && !rule)
      source.textContent = (first?.value || rule?.field || '待绑定') + (from.length > 1 ? ' +' + (from.length - 1) : '')
      target.textContent = first ? sections[first.in] + '.' + first.name : branch || '配置映射'
      const transfers = from.map(p => (p.value || '待选择') + ' → ' + sections[p.in] + '.' + p.name)
      if (rule) transfers.push('条件 · ' + rule.field)
      control.title = transfers.join('\n') || '配置前置字段'
      control.setAttribute('aria-label', '编辑第 ' + i + ' 步到第 ' + (i + 1) + ' 步的映射 · ' + control.title)
      control.setAttribute('aria-expanded', String(linking && active === i))
      control.classList.toggle('hd-cross', chain[i - 1].service !== step.service)
      control.classList.toggle('hd-broken', broken)
    }
    inspector.hidden = !linking
    if (linking) bindings(chain, active)
    else {
      linkState = undefined
      inspector.replaceChildren()
    }
  }
  function focus(i, linking) {
    const target = linking ? edges[i].control : nodes[i].card
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  return { panel, draw, focus }
}
