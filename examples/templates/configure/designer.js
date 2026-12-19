import { mountManualApi } from './manual-api.js'

const sources = {
  id: '查询单号', tenant: '会话租户', user: '会话用户', constant: '固定值',
  page: '页码（从 1 开始）', offset: '偏移量（从 0 开始）', size: '每页条数', filter: '员工填写的筛选值',
}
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
const defaultPageSize = 20
const listSources = ['page', 'offset', 'size', 'filter']
const exclusiveSources = ['id', ...listSources]
const sessionSource = ({ type }) => type === 'string' || type === 'integer'
const required = parameter => parameter.required || parameter.in === 'path'
const validPageSize = size => Number.isInteger(size) && size >= 1 && size <= 50
const fieldPath = (operation, field) => Object.hasOwn(operation.fieldPaths ?? {}, field) ? operation.fieldPaths[field] : [field]
const fieldName = (operation, field) => normalized(fieldPath(operation, field).at(-1))

function usableSource(from, parameter, array) {
  if (from === 'constant') return true
  if (!listSources.includes(from)) return sessionSource(parameter)
  return Boolean(array) && (from === 'filter' || parameter.type !== 'boolean')
}

function inferListSources(parameters) {
  const match = (from, pattern) => uniqueMatch(parameters, parameter =>
    parameter.in === 'query' && usableSource(from, parameter, true) && pattern.test(normalized(parameter.name)))
  const page = match('page', /^(?:page|pageno|pagenum|pagenumber|currentpage)$/)
  const offset = page ? undefined : match('offset', /^(?:offset|skip|startindex|startoffset|rowoffset)$/)
  const size = match('size', /^(?:pagesize|size|limit|perpage|countperpage|top)$/)
  const filter = match('filter', /^(?:filter|status|state|q|search|keyword|query)$/)
  return new Map(Object.entries({ page, offset, size, filter }).filter(([, parameter]) => parameter)
    .map(([from, parameter]) => [parameter, from]))
}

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

function inferOwner(operation, fields, inputs) {
  return Object.fromEntries(Object.entries(roles).map(([role, matches]) => {
    const names = inputs.filter(input => input.source.value === role).map(input => normalized(input.parameter.name))
    const name = field => role === 'id' ? fieldName(operation, field) : identityName(field)
    const candidates = fields.filter(field => role === 'id' ? !identityRole(field, {}) : matches(name(field)))
    const sameName = uniqueMatch(candidates, field => names.includes(name(field)))
    const direct = uniqueMatch(candidates, field => fieldPath(operation, field).length === 1 && matches(name(field)))
    return [role, sameName ?? direct ?? uniqueMatch(candidates, field => matches(name(field))) ?? '']
  }))
}

function defaultAlias(field) {
  const name = field.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[0-9]/, digit => '_' + digit).slice(0, 63)
  return reserved(name) ? '_' + name : name
}

function identityName(field) {
  const parts = field.split('.')
  const leaf = parts.at(-1)
  return normalized(/^(?:id|key|code|slug|uuid)$/i.test(leaf) ? parts.slice(-2).join('') : leaf)
}

function identityRole(field, owner) {
  const name = identityName(field)
  if (tenantName(name)) return 'tenant'
  if (userName(name)) return 'user'
  if (owner.tenant && normalized(field) === normalized(owner.tenant)) return 'tenant'
  if (owner.user && normalized(field) === normalized(owner.user)) return 'user'
}

function validAlias(alias, owner) {
  return aliasPattern.test(alias) && !reserved(alias) && !sensitive(alias) && !identityRole(alias, owner)
}

export function connectorDesigner({ root, request, context }) {
  mountManualApi({ root, load: async text => {
    if (!await load(() => text)) throw Error('INVALID_INPUT')
  } })
  const panel = element('div', { className: 'connector-designer' })
  const sourceText = element('textarea', { rows: 3, placeholder: '粘贴 OpenAPI JSON 或 YAML', spellcheck: false, autocomplete: 'off' })
  const fileInput = element('input', { type: 'file', accept: '.json,.yaml,.yml,application/json,application/yaml,text/yaml' })
  const importButton = caption('button', '解析文档')
  const sampleButton = caption('button', '载入示例', 'secondary')
  const listSampleButton = caption('button', '载入列表示例', 'secondary')
  const documentControls = [sourceText, fileInput, importButton, sampleButton, listSampleButton]
  importButton.type = sampleButton.type = listSampleButton.type = 'button'
  const actions = element('div', { className: 'cd-actions' })
  actions.append(importButton, sampleButton, listSampleButton)
  const status = caption('p', '', 'cd-status')
  status.setAttribute('role', 'status')
  const discovery = element('div', { className: 'cd-discovery', hidden: true })
  const filter = element('input', { type: 'search', placeholder: '搜索路径、操作 ID 或列表', autocomplete: 'off' })
  const operationsSelect = element('select')
  const operationCount = caption('p', '', 'cd-note cd-operation-count')
  operationCount.setAttribute('role', 'status')
  const blocked = element('details', { className: 'cd-blocked' })
  const blockedTitle = element('summary')
  const blockedList = element('ul')
  blocked.append(blockedTitle, blockedList)
  discovery.append(labeled('搜索接口', filter), labeled('只读 GET 接口', operationsSelect), operationCount, blocked)
  const settings = element('div', { className: 'cd-settings', hidden: true })
  panel.append(caption('h3', 'OpenAPI 接口设计器'), labeled('OpenAPI 文档', sourceText),
    labeled('导入 JSON、YAML 或连接器映射草稿', fileInput), actions, status, discovery, settings)
  root.append(panel)

  let operations = [], importedText, busy = false, current, loadVersion = 0
  const dirty = () => sourceText.value !== importedText
  const operation = () => !busy && !dirty() ? current?.row.operation : undefined
  const parameter = from => operation() && current.inputs.find(input => input.source.value === from)?.parameter
  const notify = () => panel.dispatchEvent(new Event('connectorchange', { bubbles: true }))

  function paintStatus(message = '', error = false) {
    status.textContent = message
    status.classList.toggle('cd-error', error)
    status.hidden = !message
  }

  function paintOperations() {
    const terms = filter.value.toLowerCase().split(/\s+/).filter(Boolean)
    const matches = row => terms.every(term => row.search.includes(term))
    const available = operations.filter(row => !row.reason && matches(row))
    const selected = current?.row
    const label = ({ operation }) => `GET ${operation.path} · ${operation.id} · ${operation.array ? '列表' : '单条'}`
    operationsSelect.replaceChildren(option('', available.length ? '请选择接口' : '没有匹配的 GET 接口'))
    for (const row of available) operationsSelect.append(option(row.key, label(row)))
    if (selected && !available.includes(selected)) {
      operationsSelect.append(option(selected.key, label(selected) + '（当前配置）'))
    }
    operationsSelect.value = selected?.key ?? ''
    operationsSelect.disabled = !available.length && !selected
    operationCount.textContent = `显示 ${available.length} 个可配置接口`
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

  function applyPreset(preset) {
    if (!Array.isArray(preset.inputs) || !Array.isArray(preset.outputs)) throw Error('preset')
    for (const [name, control] of Object.entries(current.ownerControls)) {
      control.value = preset.owner?.[name] ?? ''
      if (!control.value) throw Error('preset')
    }
    const entries = new Map(preset.inputs.map(entry => [entry.name, entry]))
    if (entries.size !== preset.inputs.length) throw Error('preset')
    let missingConstant = false
    for (const { parameter, source, constant, constantLabel } of current.inputs) {
      const entry = entries.get(parameter.name)
      source.value = entry?.from ?? ''
      if (entry && (!source.value || (entry.value !== undefined &&
        (entry.from !== 'constant' || typeof entry.value !== 'string')))) throw Error('preset')
      constant.value = entry?.value ?? ''
      constantLabel.hidden = source.value !== 'constant'
      if (!constantLabel.hidden && !constant.value.trim()) missingConstant = true
      entries.delete(parameter.name)
    }
    if (entries.size) throw Error('preset')
    if (preset.pageSize !== undefined) {
      if (!current.pageSize || !validPageSize(preset.pageSize)) throw Error('preset')
      current.pageSize.value = preset.pageSize
    }
    for (const { field, alias, checkbox } of current.outputRows) {
      const entry = preset.outputs.find(item => item.field === field)
      checkbox.checked = Boolean(entry)
      if (entry) alias.value = entry.alias
    }
    paintPreview()
    if (current.outputRows.filter(row => row.checkbox.checked).length !== preset.outputs.length) throw Error('preset')
    paintStatus(missingConstant ? '已载入草稿。请补填固定值并核对映射。' : '已载入草稿。请核对字段映射。')
  }

  async function load(getDocument, presetOnly = false) {
    const version = ++loadVersion
    busy = true
    for (const control of documentControls) control.disabled = true
    syncDocument()
    notify()
    paintStatus('正在读取并解析文档…')
    let preset
    try {
      const input = await getDocument()
      if (version !== loadVersion) return false
      if (presetOnly) {
        if (input?.format !== 'dsh.connector/1') throw Error('preset')
        preset = input
      } else {
        if (typeof input !== 'string' || !input.trim()) throw Error('empty')
        if (input.length > 1024 * 1024) throw Error('size')
        try {
          const data = JSON.parse(input)
          if (data?.format === 'dsh.connector/1') preset = data
        } catch { /* YAML is parsed by the SDK on the server. */ }
      }
      const text = preset ? JSON.stringify(preset.spec) : input
      if (typeof text !== 'string' || !text.trim()) {
        throw Error('preset')
      }
      if (text.length > 1024 * 1024) throw Error('size')
      sourceText.value = text
      const sourceValue = sourceText.value
      if (!preset && importedText === sourceValue) {
        paintStatus('已解析此文档。')
        return true
      }
      importedText = undefined
      selectOperation(undefined)
      const result = await request('openapi', { text })
      if (version !== loadVersion) return false
      const rows = result.operations.map((operation, index) => ({
        operation, key: String(index), reason: unsupported(operation),
        search: [operation.method, operation.path, operation.id, operation.array ? '列表 list' : '单条 single']
          .join(' ').toLowerCase(),
      }))
      const available = rows.filter(row => !row.reason)
      const selected = preset ? available.find(row => row.operation.id === preset.operationId)
        : available.length === 1 ? available[0] : undefined
      if (preset && !selected) throw Error('preset')
      operations = rows
      importedText = sourceValue
      filter.value = ''
      selectOperation(selected)
      paintOperations()
      if (preset) applyPreset(preset)
      else paintStatus(available.length ? `已识别 ${available.length} 个可配置的 GET 接口。` : '文档没有可配置的 GET 接口。')
      return true
    } catch (error) {
      if (version !== loadVersion) return false
      if (preset || presetOnly) {
        importedText = undefined
        selectOperation(undefined)
      }
      paintStatus(error.message === 'size' ? '请拆分为不超过 1 MiB 的接口文档。'
        : error.message === 'empty' ? '请选择文件或粘贴 OpenAPI 文档。'
        : preset || presetOnly ? '无法载入映射草稿，请核对接口、字段及参数来源。'
        : error.code === 'QUOTA_EXCEEDED' || error.message === 'QUOTA_EXCEEDED' ? '接口文档超出解析范围，请按业务模块拆分后重试。'
        : '无法解析 OpenAPI 文档或读取示例。请检查文档格式、接口数量或重试。', true)
      return false
    } finally {
      if (version === loadVersion) {
        busy = false
        for (const control of documentControls) control.disabled = false
        syncDocument()
        notify()
      }
    }
  }

  function selectOperation(row) {
    current = undefined
    settings.replaceChildren()
    if (!row) return
    const { operation } = row
    const fields = [...new Set(operation.fields ?? [])].filter(field => fieldPath(operation, field)
      .every(part => !reserved(part) && !sensitive(part)))
    const parameters = operation.parameters ?? []
    const idCandidates = parameters.filter(parameter => sessionSource(parameter) && idName(normalized(parameter.name)))
    const idInput = uniqueMatch(idCandidates, required) ?? (!operation.array && idCandidates.length === 1 ? idCandidates[0] : undefined)
    const inferredSources = operation.array ? inferListSources(parameters) : new Map()
    const inputList = element('div', { className: 'cd-list' })
    const inputs = parameters.map(parameter => {
      const key = normalized(parameter.name)
      const source = element('select')
      source.append(option('', required(parameter) ? '请选择来源' : '省略'))
      for (const [from, label] of Object.entries(sources)) {
        if (usableSource(from, parameter, operation.array)) source.append(option(from, label))
      }
      if (parameter === idInput) source.value = 'id'
      else if ((operation.array || required(parameter)) && sessionSource(parameter)) {
        if (tenantName(key)) source.value = 'tenant'
        if (userName(key)) source.value = 'user'
      }
      if (!source.value) source.value = inferredSources.get(parameter) ?? ''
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
      return { parameter, source, constant, constantLabel }
    })
    if (!inputs.length) inputList.append(caption('p', '此接口未声明可映射的参数。', 'cd-note'))
    const paging = element('div', { className: 'cd-pagination', hidden: !operation.array })
    const pageSize = operation.array ? element('input', {
      type: 'number', min: 1, max: 50, step: 1, value: defaultPageSize,
    }) : undefined
    const paginationNote = caption('p', '', 'cd-note')
    if (pageSize) {
      paging.append(labeled('每页条数', pageSize), paginationNote)
      pageSize.addEventListener('input', paintPreview)
    }
    const owners = element('div', { className: 'cd-owners' })
    const inferred = inferOwner(operation, fields, inputs)
    const ownerControls = Object.fromEntries(Object.entries(ownerLabels).map(([role, label]) => {
      const select = element('select')
      select.append(option('', '请选择返回字段'), ...fields.map(field => option(field, field)))
      select.value = inferred[role]
      select.addEventListener('change', paintPreview)
      owners.append(labeled(label, select))
      return [role, select]
    }))
    const outputList = element('div', { className: 'cd-list' })
    const outputFields = fields.filter(field => !identityRole(field, {}))
    const suggested = new Set(outputFields.filter(field => suggestedOutputs.has(fieldName(operation, field))).slice(0, 5))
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
    const outputSearch = element('input', { type: 'search', placeholder: '例如 customer.name', autocomplete: 'off' })
    const outputCount = caption('p', '', 'cd-note')
    const noOutputs = caption('p', '', 'cd-note')
    outputSearch.addEventListener('input', paintPreview)
    outputList.append(noOutputs)
    const preview = element('div', { className: 'cd-preview' })
    preview.setAttribute('aria-label', '映射预览')
    const responsePath = ['$', ...(operation.responsePath ?? [])].join('.') + (operation.array ? '[*]' : '')
    const ownershipNote = operation.array
      ? '逐行核对租户、员工和单号授权。请选择每条记录内的三个不同字段。'
      : '从记录内选择三个不同字段，用于核对当前会话和查询单号。'
    settings.append(caption('h4', '请求参数'), inputList, paging, caption('h4', '返回记录归属'),
      caption('p', `记录位置 ${responsePath}。 ${ownershipNote}`, 'cd-note'), owners, caption('h4', '业务输出'))
    if (outputRows.length > 8) settings.append(labeled('搜索输出字段', outputSearch))
    settings.append(outputCount, outputList, caption('h4', '映射预览'), preview)
    current = { row, inputs, ownerControls, outputRows, outputCount, outputSearch, noOutputs, preview, pageSize, paginationNote }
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
    const selectedSources = new Set(current.inputs.map(input => input.source.value))
    for (const { source } of current.inputs) {
      for (const item of source.options) {
        const from = item.value
        const alternative = from === 'page' ? 'offset' : from === 'offset' ? 'page' : ''
        item.disabled = from !== source.value && exclusiveSources.includes(from) &&
          (selectedSources.has(from) || Boolean(alternative && selectedSources.has(alternative)))
      }
    }
    if (current.pageSize) {
      current.pageSize.setAttribute('aria-invalid', String(!validPageSize(current.pageSize.valueAsNumber)))
      current.paginationNote.textContent = selectedSources.has('page') ? '按页码请求，第一页为 1。'
        : selectedSources.has('offset') ? '按偏移量请求，第一页从 0 开始。'
        : '可在请求参数中映射页码或偏移量。'
    }
    const search = current.outputSearch.value.trim().toLowerCase()
    const projectedOutputs = current.outputRows.filter(row => {
      const identity = identityRole(row.field, owner)
      if (identity) row.checkbox.checked = false
      row.alias.disabled = !row.checkbox.checked
      row.line.hidden = Boolean(identity) || ![row.field, row.alias.value].some(value => value.toLowerCase().includes(search))
      return !identity
    })
    const active = projectedOutputs.filter(row => row.checkbox.checked)
    const aliasValues = active.map(row => row.alias.value.toLowerCase())
    for (const row of projectedOutputs) {
      const alias = row.alias.value
      row.alias.setAttribute('aria-invalid', String(row.checkbox.checked &&
        (!validAlias(alias, owner) || aliasValues.filter(value => value === alias.toLowerCase()).length > 1)))
      row.checkbox.disabled = !row.checkbox.checked && active.length >= outputLimit
    }
    current.noOutputs.hidden = projectedOutputs.some(row => !row.line.hidden)
    current.noOutputs.textContent = projectedOutputs.length ? '没有匹配的业务字段。' : '没有可投影的业务字段。'
    current.outputCount.textContent = `已选 ${active.length} / ${outputLimit} 个。至少选择 1 个，别名须为不同的英文标识符。`
    const session = context() ?? {}
    const requestLabels = current.inputs.filter(input => input.source.value).map(({ parameter, source, constant }) => {
      const from = source.value
      const pending = from === 'constant' ? !constant.value.trim()
        : (from === 'tenant' || from === 'user') && !session[from]
      return `${parameter.name} ← ${sources[from]}${pending ? '（待填写）' : ''}`
    })
    current.preview.replaceChildren(
      previewCard('请求', requestLabels.length || current.inputs.length ? requestLabels : ['无请求参数']),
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
    const boundSources = new Set()
    for (const { parameter, source, constant } of current.inputs) {
      const from = source.value
      if (required(parameter) && !from) throw new Error(`请选择参数 ${parameter.name} 的来源。`)
      if (!from) continue
      if (!usableSource(from, parameter, operation.array)) throw new Error(`参数 ${parameter.name} 不支持此来源。`)
      if (exclusiveSources.includes(from) && boundSources.has(from)) throw new Error(`「${sources[from]}」只能映射一个参数。`)
      boundSources.add(from)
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
    if (!operation.array && !boundSources.has('id')) throw new Error('请将一个参数映射为查询单号。')
    if (boundSources.has('page') && boundSources.has('offset')) throw new Error('请选择页码或偏移量作为分页参数。')
    const pageSize = current.pageSize?.valueAsNumber
    if (operation.array && !validPageSize(pageSize)) throw new Error('每页条数须为 1–50 的整数。')
    const outputs = current.outputRows.filter(row => row.checkbox.checked && !identityRole(row.field, owner))
      .map(({ field, alias }) => ({ field, alias: alias.value }))
    if (!outputs.length || outputs.length > outputLimit) throw new Error('请选择 1–16 个业务输出字段。')
    if (outputs.some(({ alias }) => !validAlias(alias, owner))) {
      throw new Error('输出别名须以英文字母或下划线开头，仅含英文字母、数字或下划线，最多 63 位。请避开保留键和敏感名称。')
    }
    if (new Set(outputs.map(output => output.alias.toLowerCase())).size !== outputs.length) throw new Error('输出别名不能重复。')
    return { spec: operation.spec, operationId: operation.id, inputs, owner, outputs, ...(operation.array && { pageSize }) }
  }

  function refresh() {
    syncDocument()
    paintPreview()
    notify()
  }

  function summary() {
    if (busy) return '正在解析 OpenAPI 文档'
    if (!current || dirty()) return '待选择 OpenAPI 接口'
    const count = current.outputRows.filter(row => row.checkbox.checked).length
    return `OpenAPI · ${current.row.operation.id} · ${current.row.operation.array ? '列表' : '单条'} · ${count} 个输出字段`
  }

  sourceText.addEventListener('input', () => {
    syncDocument()
    paintStatus(sourceText.value.trim() && dirty() ? '文档已修改，请解析。' : '')
  })
  importButton.addEventListener('click', () => load(() => sourceText.value))
  sampleButton.addEventListener('click', () => load(async () => (await request('sample')).text))
  listSampleButton.addEventListener('click', () => load(async () => (await request('listSample')).text))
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
    if (event.key === 'Enter' && !event.isComposing && ['text', 'search', 'number'].includes(event.target.type)) event.preventDefault()
  })
  paintStatus()
  return { read, refresh, summary, operation, parameter, loadPreset: preset => load(() => preset, true) }
}
