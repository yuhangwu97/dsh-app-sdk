const sampleValues = { status: '处理中', priority: '普通', updatedAt: '2026-01-01', name: '示例客户' }
const previewErrors = {
  DENIED: '样例归属核对未通过。请检查每条记录的企业、员工和单号。',
  INVALID_OUTPUT: '样例响应与映射不匹配。请检查返回路径、记录类型和字段。',
  INVALID_INPUT: '样例参数或响应无效。请检查映射、分页和筛选值。',
}

function setSampleField(row, path, value) {
  let parent = row
  for (const key of path.slice(0, -1)) {
    parent[key] ??= Object.create(null)
    parent = parent[key]
  }
  parent[path.at(-1)] = value
}

function sampleResponse(mapping, operation, { tenant, user }, ticket) {
  const api = mapping.spec.paths[operation.path].get
  const responsePath = operation.responsePath ?? []
  const schema = responsePath.reduce((item, key) => item?.properties?.[key],
    api.responses['200'].content['application/json'].schema)
  const recordSchema = operation.array ? schema?.items : schema
  const pathFor = field => Object.hasOwn(operation.fieldPaths ?? {}, field) ? operation.fieldPaths[field] : [field]
  const typeFor = path => path.reduce((item, key) => item?.properties?.[key], recordSchema)?.type
  const sampleRecord = recordId => {
    const row = Object.create(null)
    for (const { field } of mapping.outputs) {
      const path = pathFor(field)
      const type = typeFor(path)
      const name = path.at(-1)
      const value = type === 'boolean' ? true : type === 'integer' || type === 'number' ? 1
        : Object.hasOwn(sampleValues, name) ? sampleValues[name] : '样例值'
      setSampleField(row, path, value)
    }
    for (const [role, value] of Object.entries({ tenant, user, id: recordId })) {
      const path = pathFor(mapping.owner[role])
      const type = typeFor(path)
      const number = Number(value)
      const numeric = ['integer', 'number'].includes(type) && Number.isSafeInteger(number) && String(number) === value
      setSampleField(row, path, numeric ? number : value)
    }
    if (recordSchema?.properties?.internalNote && !Object.hasOwn(row, 'internalNote')) row.internalNote = '模拟内部备注'
    return row
  }
  let value
  if (operation.array) {
    const numeric = ['integer', 'number'].includes(typeFor(pathFor(mapping.owner.id)))
    const ids = ticket ? [ticket] : numeric ? ['1', '2'] : ['T-1001', 'T-1002']
    value = ids.slice(0, mapping.pageSize ?? 20).map(sampleRecord)
  } else {
    value = sampleRecord(ticket)
  }
  return responsePath.reduceRight((nested, key) => ({ [key]: nested }), value)
}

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
  id.autocomplete = 'off'
  id.spellcheck = false
  const filter = el('input')
  filter.maxLength = 512
  filter.autocomplete = 'off'
  filter.spellcheck = false
  const response = el('textarea')
  response.rows = 6
  response.spellcheck = false
  response.placeholder = '可粘贴脱敏后的完整 JSON 响应，或点击「生成样例」。'
  const field = (text, input) => {
    const label = el('label', text)
    label.append(input)
    return label
  }
  const idField = field('样例单号', id)
  const filterLabel = el('span', '样例筛选值')
  const filterField = el('label')
  filterField.append(filterLabel, filter)
  const queryFields = el('div', '', 'cp-query')
  queryFields.append(idField, filterField)
  const queryNote = el('p', '', 'cp-query-note')
  const fill = el('button', '生成样例', 'secondary')
  const run = el('button', '预览员工可见字段')
  fill.type = run.type = 'button'
  const status = el('p')
  const output = el('pre')
  const actions = el('div', '', 'cp-actions')
  actions.append(fill, run)
  status.setAttribute('role', 'status')
  toggle.append(el('summary', '用样例核对员工可见结果'),
    el('p', '只核对映射及记录归属。请使用虚构或已脱敏的数据，样例不会写入配置或发送至业务系统。', 'hint'),
    queryNote, queryFields, field('样例响应', response), actions, status, output)
  toggle.classList.add('connector-sample-preview')
  root.replaceChildren(toggle)
  let serial = 0, previousOperation, previousIdParameter, previousFilterParameter
  function clear() {
    serial++
    const operation = designer.operation()
    const idParameter = designer.parameter('id')
    const filterParameter = designer.parameter('filter')
    if (operation) {
      const changedOperation = operation !== previousOperation
      if (changedOperation && previousOperation) response.value = ''
      if (changedOperation || idParameter !== previousIdParameter)
        id.value = idParameter?.type === 'integer' ? '1' : 'T-1001'
      if (changedOperation || filterParameter !== previousFilterParameter) filter.value = ''
      previousOperation = operation
      previousIdParameter = idParameter
      previousFilterParameter = filterParameter
    }
    idField.hidden = !operation || (operation.array && !idParameter)
    filterField.hidden = !filterParameter
    filterLabel.textContent = filterParameter
      ? `样例筛选值（${filterParameter.name} · ${filterParameter.required || filterParameter.in === 'path' ? '必填' : '可选'}）`
      : '样例筛选值'
    queryFields.hidden = idField.hidden && filterField.hidden
    queryNote.hidden = !operation?.array
    queryNote.textContent = '预览第 1 页。服务端逐行核对记录归属。'
    status.className = status.textContent = output.textContent = ''
    status.hidden = true
    output.hidden = true
  }

  function showStatus(message, kind = '') {
    status.className = kind
    status.textContent = message
    status.hidden = false
  }

  clear()
  for (const node of [id, filter, response, builder]) {
    node.addEventListener('input', clear)
    node.addEventListener('change', clear)
  }
  builder.addEventListener('connectorchange', clear)
  queryFields.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) event.preventDefault()
  })

  function previewInputs() {
    const mapping = designer.read()
    const operation = designer.operation()
    const { tenant, user } = context() ?? {}
    if (!tenant || !user) throw Error('请先填写企业和员工身份。')
    const usesId = mapping.inputs.some(input => input.from === 'id')
    const ticket = usesId ? id.value.trim() : ''
    if (usesId && !ticket) throw Error('请先填写样例单号。')
    const filterParameter = designer.parameter('filter')
    return { mapping, operation, tenant, user, ticket, filterParameter }
  }

  fill.onclick = () => {
    clear()
    try {
      const { mapping, operation, tenant, user, ticket } = previewInputs()
      response.value = JSON.stringify(sampleResponse(mapping, operation, { tenant, user }, ticket), null, 2)
    } catch (error) {
      showStatus(error.message, 'error')
    }
  }
  run.onclick = async () => {
    clear()
    const version = serial
    try {
      const { mapping, operation, tenant, user, ticket, filterParameter } = previewInputs()
      if (!response.value.trim()) throw Error('请先生成或填写样例响应。')
      const filterValue = filterParameter ? filter.value.trim() : ''
      if (!filterValue && (filterParameter?.required || filterParameter?.in === 'path'))
        throw Error(`请填写样例筛选值（${filterParameter.name}）。`)
      if (response.value.length > 256 * 1024) throw Error('请将样例响应缩减至 256 KiB 以内。')
      try { JSON.parse(response.value) }
      catch { throw Error('样例响应须为有效的 JSON。') }
      const query = operation.array
        ? JSON.stringify({ page: 1, ...(filterValue && { filter: filterValue }), ...(ticket && { id: ticket }) })
        : ticket
      run.disabled = true
      showStatus('正在核对样例响应…')
      const { result } = await request('preview', { mapping, tenant, user, id: query, response: response.value })
      if (version !== serial) return
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
        (operation.array && (result.page !== 1 || !Array.isArray(result.items))))
        throw Error('样例核验返回格式异常。')
      const message = operation.array
        ? `第 ${result.page} 页归属核对通过 · 员工可见 ${result.items.length} 条记录，每条 ${mapping.outputs.length} 个字段`
        : `归属核对通过 · 员工可见 ${Object.keys(result).length} 个字段`
      showStatus(message, 'ok')
      output.textContent = JSON.stringify(result, null, 2)
      output.hidden = false
    } catch (error) {
      if (version === serial) {
        const key = error.code ?? error.message
        showStatus(Object.hasOwn(previewErrors, key) ? previewErrors[key] : error.message, 'error')
      }
    } finally { run.disabled = false }
  }
  return clear
}
