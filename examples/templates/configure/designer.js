const sources = { id: '查询单号', tenant: '会话租户', user: '会话用户', constant: '固定值' }
const ownerLabels = { tenant: '租户字段', user: '用户字段', id: '单号字段' }
const aliasPattern = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const reservedKeys = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype', '_method'].map(key => key.toLowerCase()))
const reserved = key => reservedKeys.has(key.toLowerCase())
const normalized = name => name.toLowerCase().replace(/[^a-z0-9]/g, '')
const tenantName = name => /^(?:tenant|org|organisation|organization|company|workspace)(?:id|key|code|slug|uuid)?$/.test(name)
const userName = name => /^(?:user|reader|employee|staff|member|principal|subject|person|owner|account)(?:id|key|code|slug|uuid)?$/.test(name)
const idName = name => /^(?:id|uuid|(?:ticket|order|expense|record|case|request|document|invoice|resource|item|task|issue)(?:id|uuid|number|no|code|key))$/.test(name)
const sensitive = name => /(?:password|passwd|passphrase|secret|token|credential|apikey|accesskey|privatekey|authentication|authorization|cookie|sessionid|email|phone|mobile|address|idcard|identitynumber|ssn|bankaccount|creditcard|internalnote)|(?:pwd)(?:id|hash|key|value)?$/.test(normalized(name))
const suggestedOutputs = new Set(['status', 'state', 'priority', 'updatedat', 'createdat'])
const roles = { tenant: tenantName, user: userName, id: idName }
const outputLimit = 16
const sessionSource = ({ type }) => type === 'string' || type === 'integer'

function element(tag, properties = {}) {
  return Object.assign(document.createElement(tag), properties)
}

const caption = (tag, textContent, className = '') => element(tag, { textContent, className })
const option = (value, textContent) => element('option', { value, textContent })

function labeled(title, control) {
  const label = element('label')
  label.append(caption('span', title), control)
  return label
}

function uniqueMatch(items, matches) {
  const candidates = items.filter(matches)
  return candidates.length === 1 ? candidates[0] : undefined
}

function unsupported(operation) {
  if (operation.reason) return operation.reason
  if (operation.method.toUpperCase() !== 'GET') return '此向导仅配置只读 GET，写操作需要单独配置审批及回执。'
  if (!operation.id || !operation.spec) return '缺少接口标识或可用的精简文档。'
  return ''
}

function inferOwner(fields, inputs) {
  return Object.fromEntries(Object.entries(roles).map(([role, matches]) => {
    const names = inputs.filter(input => input.source.value === role).map(input => normalized(input.parameter.name))
    const sameName = uniqueMatch(fields, field => names.includes(normalized(field)))
    return [role, sameName ?? uniqueMatch(fields, field => matches(normalized(field))) ?? '']
  }))
}

function defaultAlias(field) {
  const name = field.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[0-9]/, digit => '_' + digit).slice(0, 63)
  return reserved(name) ? '_' + name : name
}

function identityRole(field, owner) {
  const name = normalized(field)
  if (tenantName(name)) return 'tenant'
  if (userName(name)) return 'user'
  if (name === normalized(owner.tenant) && owner.tenant) return 'tenant'
  if (name === normalized(owner.user) && owner.user) return 'user'
}

function validAlias(alias, owner) {
  return aliasPattern.test(alias) && !reserved(alias) && !sensitive(alias) && !identityRole(alias, owner)
}

export function connectorDesigner({ root, request, context }) {
  const panel = element('div', { className: 'connector-designer' })
  const sourceText = element('textarea', { rows: 3, placeholder: '粘贴 OpenAPI JSON 或 YAML', spellcheck: false, autocomplete: 'off' })
  const fileInput = element('input', { type: 'file', accept: '.json,.yaml,.yml,application/json,application/yaml,text/yaml' })
  const importButton = caption('button', '解析文档')
  const sampleButton = caption('button', '载入示例', 'secondary')
  importButton.type = sampleButton.type = 'button'
  const actions = element('div', { className: 'cd-actions' })
  actions.append(importButton, sampleButton)
  const status = caption('p', '', 'cd-status')
  status.setAttribute('role', 'status')
  const discovery = element('div', { className: 'cd-discovery', hidden: true })
  const filter = element('input', { type: 'search', placeholder: '按路径或操作 ID 筛选', autocomplete: 'off' })
  const operationsSelect = element('select')
  const blocked = element('details', { className: 'cd-blocked', open: true })
  const blockedTitle = element('summary')
  const blockedList = element('ul')
  blocked.append(blockedTitle, blockedList)
  discovery.append(labeled('筛选接口', filter), labeled('只读 GET 接口', operationsSelect), blocked)
  const settings = element('div', { className: 'cd-settings', hidden: true })
  panel.append(caption('h3', 'OpenAPI 接口设计器'), labeled('OpenAPI 文档', sourceText),
    labeled('导入 JSON、YAML 或连接器映射草稿', fileInput), actions, status, discovery, settings)
  root.append(panel)

  let operations = [], importedText, busy = false, current
  const dirty = () => sourceText.value !== importedText

  function paintStatus(message = '', error = false) {
    status.textContent = message
    status.classList.toggle('cd-error', error)
    status.hidden = !message
  }

  function paintOperations() {
    const query = filter.value.trim().toLowerCase()
    const matches = ({ operation }) => [operation.method, operation.path, operation.id]
      .some(value => (value ?? '').toLowerCase().includes(query))
    const available = operations.filter(row => !row.reason && matches(row))
    const selected = current?.row
    const label = ({ operation }) => `GET ${operation.path} · ${operation.id}`
    operationsSelect.replaceChildren(option('', available.length ? '请选择接口' : '没有匹配的 GET 接口'))
    for (const row of available) operationsSelect.append(option(row.key, label(row)))
    if (selected && !available.includes(selected)) {
      operationsSelect.append(option(selected.key, label(selected) + '（当前配置）'))
    }
    operationsSelect.value = selected?.key ?? ''
    operationsSelect.disabled = !available.length && !selected
    const unavailable = operations.filter(row => row.reason && matches(row))
    blocked.hidden = !unavailable.length
    blockedTitle.textContent = `不支持的接口（${unavailable.length}）`
    blockedList.replaceChildren(...unavailable.map(({ operation, reason }) => {
      const row = element('li')
      row.append(caption('code', `${operation.method} ${operation.path}`), caption('span', reason))
      return row
    }))
  }

  function syncDocument() {
    const ready = importedText !== undefined && !dirty() && !busy
    discovery.hidden = !ready
    settings.hidden = !ready || !current
  }

  async function load(getText) {
    if (busy) return
    busy = true
    for (const control of [sourceText, fileInput, importButton, sampleButton]) control.disabled = true
    syncDocument()
    paintStatus('正在读取并解析文档…')
    try {
      const text = await getText()
      if (typeof text !== 'string' || !text.trim()) {
        paintStatus('请选择文件或粘贴 OpenAPI 文档。', true)
        return
      }
      sourceText.value = text
      const sourceValue = sourceText.value
      if (importedText === sourceValue) {
        paintStatus('已解析此文档。')
        return
      }
      if (text.length > 1024 * 1024) throw Error('size')
      let preset
      try {
        const data = JSON.parse(text)
        if (data?.format === 'dsh.connector/1') preset = data
      } catch { /* YAML is parsed by the SDK on the server. */ }
      const result = await request('openapi', { text: preset ? JSON.stringify(preset.spec) : text })
      const rows = result.operations.map((operation, index) => ({ operation, key: String(index), reason: unsupported(operation) }))
      const available = rows.filter(row => !row.reason)
      operations = rows
      importedText = sourceValue
      filter.value = ''
      selectOperation(available.length === 1 ? available[0] : undefined)
      paintOperations()
      if (preset) {
        try {
          if (!current || current.row.operation.id !== preset.operationId) throw Error()
          for (const [name, control] of Object.entries(current.ownerControls)) control.value = preset.owner[name]
          for (const { parameter, source } of current.inputs) {
            const entry = preset.inputs.find(item => item.name === parameter.name)
            source.value = entry?.from || ''
            source.dispatchEvent(new Event('change'))
          }
          for (const { field, alias, checkbox } of current.outputRows) {
            const entry = preset.outputs.find(item => item.field === field)
            checkbox.checked = !!entry
            if (entry) alias.value = entry.alias
          }
          paintPreview()
          if (current.outputRows.filter(row => row.checkbox.checked).length !== preset.outputs.length) throw Error()
          paintStatus('已载入草稿。请核对字段映射，重新填写固定值和授权信息。')
          return
        } catch {
          importedText = undefined
          selectOperation(undefined)
          throw Error('preset')
        }
      }
      paintStatus(available.length ? `已识别 ${available.length} 个可配置的 GET 接口。` : '文档没有可配置的 GET 接口。')
    } catch (error) {
      paintStatus(error.message === 'size' ? '请拆分为不超过 1 MiB 的接口文档。'
        : '无法解析 OpenAPI 文档或映射草稿，请检查内容或重新选择文件。', true)
    } finally {
      busy = false
      for (const control of [sourceText, fileInput, importButton, sampleButton]) control.disabled = false
      syncDocument()
    }
  }

  function selectOperation(row) {
    current = undefined
    settings.replaceChildren()
    if (!row) return
    const { operation } = row
    const fields = [...new Set(operation.fields ?? [])].filter(field => !reserved(field) && !sensitive(field))
    const parameters = operation.parameters ?? []
    const required = parameter => parameter.required || parameter.in === 'path'
    const idCandidates = parameters.filter(parameter => sessionSource(parameter) && idName(normalized(parameter.name)))
    const idInput = uniqueMatch(idCandidates, required) ?? (idCandidates.length === 1 ? idCandidates[0] : undefined)
    const inputList = element('div', { className: 'cd-list' })
    const inputs = parameters.map(parameter => {
      const key = normalized(parameter.name)
      const source = element('select')
      source.append(option('', required(parameter) ? '请选择来源' : '省略'))
      for (const [from, label] of Object.entries(sources)) {
        if (from === 'constant' || sessionSource(parameter)) source.append(option(from, label))
      }
      if (parameter === idInput) source.value = 'id'
      else if (required(parameter) && sessionSource(parameter)) {
        if (tenantName(key)) source.value = 'tenant'
        if (userName(key)) source.value = 'user'
      }
      const constant = element('input', { type: 'text', placeholder: '填写固定值', autocomplete: 'off', spellcheck: false })
      const constantLabel = labeled('固定值', constant)
      constantLabel.hidden = source.value !== 'constant'
      const title = element('div', { className: 'cd-name' })
      title.append(caption('code', parameter.name),
        caption('small', `${parameter.in} · ${parameter.type} · ${required(parameter) ? '必填' : '可选'}`))
      const line = element('div', { className: 'cd-row cd-input' })
      line.append(title, labeled(`${parameter.name} 的来源`, source), constantLabel)
      inputList.append(line)
      source.addEventListener('change', () => {
        constantLabel.hidden = source.value !== 'constant'
        paintPreview()
      })
      constant.addEventListener('input', paintPreview)
      return { parameter, source, constant, required: required(parameter) }
    })
    if (!inputs.length) inputList.append(caption('p', '此接口未声明可映射的参数。', 'cd-note'))
    const owners = element('div', { className: 'cd-owners' })
    const inferred = inferOwner(fields, inputs)
    const ownerControls = Object.fromEntries(Object.entries(ownerLabels).map(([role, label]) => {
      const select = element('select')
      select.append(option('', '请选择返回字段'), ...fields.map(field => option(field, field)))
      select.value = inferred[role]
      select.addEventListener('change', paintPreview)
      owners.append(labeled(label, select))
      return [role, select]
    }))
    const outputList = element('div', { className: 'cd-list' })
    const outputFields = fields.filter(field => {
      const key = normalized(field)
      return !tenantName(key) && !userName(key)
    })
    const suggested = new Set(outputFields.filter(field => suggestedOutputs.has(normalized(field))).slice(0, 5))
    const outputRows = outputFields.map(field => {
      const checkbox = element('input', { type: 'checkbox', checked: suggested.has(field) })
      const alias = element('input', { type: 'text', value: defaultAlias(field), autocomplete: 'off', spellcheck: false })
      const line = element('div', { className: 'cd-row cd-output' })
      const fieldLabel = element('label', { className: 'cd-check' })
      fieldLabel.append(checkbox, caption('code', field))
      line.append(fieldLabel, labeled(`${field} 的英文别名`, alias))
      outputList.append(line)
      checkbox.addEventListener('change', paintPreview)
      alias.addEventListener('input', paintPreview)
      return { field, checkbox, alias, line }
    })
    const outputCount = caption('p', '', 'cd-note')
    if (!outputRows.length) outputList.append(caption('p', '没有可投影的业务字段。请选择包含业务字段的接口。', 'cd-note'))
    const preview = element('div', { className: 'cd-preview' })
    preview.setAttribute('aria-label', '映射预览')
    const responsePath = operation.responsePath?.length ? ['$', ...operation.responsePath].join('.') : '$'
    settings.append(caption('h4', '请求参数'), inputList, caption('h4', '返回记录归属'),
      caption('p', `记录位置 ${responsePath}。从记录内选择三个不同字段，用于核对当前会话和查询单号。`, 'cd-note'),
      owners, caption('h4', '业务输出'), outputCount, outputList, caption('h4', '映射预览'), preview)
    current = { row, inputs, ownerControls, outputRows, outputCount, preview }
    refresh()
  }

  function collectOwner() {
    return Object.fromEntries(Object.entries(current.ownerControls).map(([role, select]) => [role, select.value]))
  }

  function previewCard(title, labels) {
    const box = element('div', { className: 'cd-preview-card' })
    box.append(caption('strong', title))
    for (const label of labels.length ? labels : ['待配置']) box.append(caption('span', label))
    return box
  }

  function paintPreview() {
    if (!current) return
    const owner = collectOwner()
    const visibleOutputs = current.outputRows.filter(row => {
      row.line.hidden = Boolean(identityRole(row.field, owner))
      if (row.line.hidden) row.checkbox.checked = false
      row.alias.disabled = !row.checkbox.checked
      return !row.line.hidden
    })
    const active = visibleOutputs.filter(row => row.checkbox.checked)
    const aliasValues = active.map(row => row.alias.value.toLowerCase())
    for (const row of visibleOutputs) {
      const alias = row.alias.value
      row.alias.setAttribute('aria-invalid', String(row.checkbox.checked &&
        (!validAlias(alias, owner) || aliasValues.filter(value => value === alias.toLowerCase()).length > 1)))
      row.checkbox.disabled = !row.checkbox.checked && active.length >= outputLimit
    }
    current.outputCount.textContent = `已选 ${active.length} / ${outputLimit} 个。至少选择 1 个，别名须为不同的英文标识符。`
    const session = context() ?? {}
    const requestLabels = current.inputs.filter(input => input.source.value).map(({ parameter, source, constant }) => {
      const from = source.value
      const pending = from === 'constant' ? !constant.value.trim()
        : (from === 'tenant' || from === 'user') && !session[from]
      return `${parameter.name} ← ${sources[from]}${pending ? '（待填写）' : ''}`
    })
    current.preview.replaceChildren(
      previewCard('请求', requestLabels),
      previewCard('归属核对', Object.entries(owner).map(([role, field]) => `${ownerLabels[role]} · ${field || '待选择'}`)),
      previewCard('输出', active.map(({ field, alias }) =>
        `${field} → ${alias.getAttribute('aria-invalid') === 'true' ? '待填写有效别名' : alias.value}`)),
    )
  }

  function read() {
    if (busy) throw new Error('请等候 OpenAPI 文档解析完成。')
    if (dirty() || !current) throw new Error('请解析 OpenAPI 文档并选择可用的 GET 接口。')
    const { operation } = current.row
    const owner = collectOwner()
    const ownership = Object.values(owner)
    if (ownership.some(field => !field) || new Set(ownership.map(normalized)).size !== 3) {
      throw new Error('请选择三个不同的返回字段来校验租户、用户和单号。')
    }
    if (identityRole(owner.tenant, owner) !== 'tenant' || identityRole(owner.user, owner) !== 'user' ||
      identityRole(owner.id, owner)) throw new Error('返回记录的租户、用户和单号字段必须对应各自的身份。')
    const inputs = []
    for (const { parameter, required, source, constant } of current.inputs) {
      const from = source.value
      if (required && !from) throw new Error(`请选择参数 ${parameter.name} 的来源。`)
      if (!from) continue
      const identity = identityRole(parameter.name, owner)
      if (identity && from !== identity) throw new Error(`参数 ${parameter.name} 必须取自${sources[identity]}。`)
      const entry = { name: parameter.name, from }
      if (from === 'constant') {
        if (!constant.value.trim() || constant.value.length > 4096) {
          throw new Error(`请为参数 ${parameter.name} 填写长度不超过 4096 的非空固定值。`)
        }
        entry.value = constant.value
      }
      inputs.push(entry)
    }
    if (inputs.filter(input => input.from === 'id').length !== 1) throw new Error('请将恰好一个参数映射为查询单号。')
    const outputs = current.outputRows.filter(row => row.checkbox.checked && !identityRole(row.field, owner))
      .map(({ field, alias }) => ({ field, alias: alias.value }))
    if (!outputs.length || outputs.length > outputLimit) throw new Error('请选择 1–16 个业务输出字段。')
    if (outputs.some(({ alias }) => !validAlias(alias, owner))) {
      throw new Error('输出别名须以英文字母或下划线开头，仅含英文字母、数字或下划线，最多 63 位。请避开保留键和敏感名称。')
    }
    if (new Set(outputs.map(output => output.alias.toLowerCase())).size !== outputs.length) throw new Error('输出别名不能重复。')
    return { spec: operation.spec, operationId: operation.id, inputs, owner, outputs }
  }

  function refresh() {
    syncDocument()
    paintPreview()
  }

  function summary() {
    if (busy) return '正在解析 OpenAPI 文档'
    if (!current || dirty()) return '待选择 OpenAPI 接口'
    const count = current.outputRows.filter(row => row.checkbox.checked).length
    return `OpenAPI · ${current.row.operation.id} · ${count} 个输出字段`
  }

  sourceText.addEventListener('input', () => {
    syncDocument()
    paintStatus(sourceText.value.trim() && dirty() ? '文档已修改，请解析。' : '')
  })
  importButton.addEventListener('click', () => load(() => sourceText.value))
  sampleButton.addEventListener('click', () => load(async () => (await request('sample')).text))
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0]
    fileInput.value = ''
    if (file?.size > 1024 * 1024) return paintStatus('请拆分为不超过 1 MiB 的接口文档。', true)
    if (file) load(() => file.text())
  })
  filter.addEventListener('input', paintOperations)
  operationsSelect.addEventListener('change', () => {
    selectOperation(operations.find(row => row.key === operationsSelect.value && !row.reason))
    paintOperations()
  })
  panel.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && ['text', 'search'].includes(event.target.type)) event.preventDefault()
  })
  paintStatus()
  return { read, refresh, summary }
}
