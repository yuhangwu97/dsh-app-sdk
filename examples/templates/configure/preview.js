// The sample is submitted only to the current administrator's design service.
export function mountPreview({ root, builder, context, request, designer }) {
  const el = (tag, text, cls) => {
    const item = document.createElement(tag)
    if (text) item.textContent = text
    if (cls) item.className = cls
    return item
  }
  const toggle = el('details')
  toggle.open = true
  const id = el('input')
  id.maxLength = 128
  id.value = 'T-1001'
  const response = el('textarea')
  response.rows = 6
  response.spellcheck = false
  response.placeholder = '可粘贴脱敏后的完整 JSON 响应，或点击「生成样例」。'
  const field = (text, input) => {
    const label = el('label', text)
    label.append(input)
    return label
  }
  const fill = el('button', '生成样例', 'secondary')
  const run = el('button', '预览员工可见字段')
  const status = el('p')
  const output = el('pre')
  const actions = el('div', '', 'cp-actions')
  actions.append(fill, run)
  status.setAttribute('role', 'status')
  toggle.append(el('summary', '用样例核对员工可见结果'),
    el('p', '只核对映射及记录归属。请使用虚构或已脱敏的数据，样例不会写入配置或发送至业务系统。', 'hint'),
    field('样例单号', id), field('样例响应', response), actions, status, output)
  root.replaceChildren(toggle)
  let serial = 0
  function clear() {
    serial++
    status.className = ''
    status.textContent = output.textContent = ''
    output.hidden = true
  }
  clear()
  for (const node of [id, response, builder]) {
    node.addEventListener('input', clear)
    node.addEventListener('change', clear)
  }
  builder.addEventListener('click', clear)
  fill.onclick = () => {
    clear()
    try {
      const { owner, outputs, spec } = designer.read()
      const { tenant, user } = context()
      const ticket = id.value.trim()
      if (!ticket) throw Error('请先填写样例单号。')
      const example = { status: '处理中', priority: '普通', updatedAt: '2026-01-01', internalNote: '示例内部备注' }
      const [path] = Object.values(spec.paths)
      let schema = path.get.responses['200'].content['application/json'].schema
      const nest = []
      while (schema?.properties && nest.length < 8 && !Object.hasOwn(schema.properties, owner.id)) {
        const entry = Object.entries(schema.properties).find(([, row]) => row.type === 'object')
        if (!entry) break
        nest.push(entry[0])
        schema = entry[1]
      }
      const scalar = key => {
        const type = schema?.properties?.[key]?.type
        if (type === 'integer' || type === 'number') return 1
        if (type === 'boolean') return true
        return Object.hasOwn(example, key) ? example[key] : '样例值'
      }
      let row = Object.fromEntries(outputs.map(({ field }) => [field, scalar(field)]))
      row[owner.tenant] = tenant
      row[owner.user] = user
      row[owner.id] = ticket
      if (schema?.properties?.internalNote && !Object.hasOwn(row, 'internalNote')) row.internalNote = '模拟内部备注'
      for (const key of nest.reverse()) row = { [key]: row }
      response.value = JSON.stringify(row, null, 2)
    } catch (error) { status.className = 'error'; status.textContent = error.message }
  }
  run.onclick = async () => {
    clear()
    const version = serial
    try {
      const mapping = designer.read()
      const { tenant, user } = context()
      if (!response.value.trim() || !id.value.trim()) throw Error('请先生成或填写样例。')
      run.disabled = true
      const { result } = await request('preview', { mapping, tenant, user, id: id.value.trim(), response: response.value })
      if (version !== serial) return
      status.className = 'ok'
      status.textContent = '归属核对通过 · 员工可见 ' + Object.keys(result).length + ' 个字段'
      output.textContent = JSON.stringify(result, null, 2)
      output.hidden = false
    } catch (error) {
      if (version === serial) { status.className = 'error'; status.textContent = error.message }
    } finally { run.disabled = false }
  }
  return clear
}
