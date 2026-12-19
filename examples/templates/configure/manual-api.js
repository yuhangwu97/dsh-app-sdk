const sampleLimit = 64 * 1024
const parameterLimit = 32
const fieldName = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/
const pathSegment = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
const reserved = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype', '_method']
  .map(key => key.toLowerCase()))
const wrappers = ['data', 'payload', 'result', 'records', 'items', 'rows', 'list', 'results', 'content', 'page']
const parameterTypes = { string: '文本', integer: '整数', number: '数字', boolean: '布尔值' }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const compact = key => key.replace(/[_.-]/g, '').toLowerCase()
const owned = key => /^(?:tenant|org|organization|company|workspace|employee|staff|user|reader)(?:id|code|key|uuid)?$/
  .test(compact(key))
const sensitiveName = /(?:password|passwd|passphrase|secret|token|credential|apikey|accesskey|privatekey|authentication|authorization|cookie|sessionid|email|phone|mobile|address|idcard|identitynumber|ssn|bankaccount|creditcard|internalnote)|^auth$|pwd(?:id|hash|key|value)?$/
const sensitive = key => sensitiveName.test(compact(key)) || key.split('.').some(part => sensitiveName.test(compact(part)))

function safeName(key) {
  return fieldName.test(key) && key.split('.').every(part => part && !reserved.has(part.toLowerCase()))
}

function requestParameters(path, queryRows) {
  if (!path.startsWith('/') || path.length > 512) throw Error('请输入以 / 开头、最多 512 位的 GET 路径。')
  const parameters = []
  const seen = new Set()
  function add(name, location, required, type) {
    const key = name.toLowerCase()
    if (!safeName(name) || sensitive(name)) throw Error('参数名包含不支持的字符、保留键或敏感字段。')
    if (seen.has(key)) throw Error('路径和 Query 参数名称不能重复。')
    seen.add(key)
    parameters.push({ name, in: location, required, schema: { type } })
  }
  for (const part of path.slice(1).split('/')) {
    if (pathSegment.test(part)) continue
    const slot = /^\{([^{}]+)\}$/.exec(part)
    if (!slot) throw Error('请使用完整路径段和 {参数名} 占位符，Query 参数请单独填写。')
    add(slot[1], 'path', true, 'string')
  }
  for (const { name, type, required } of queryRows) {
    if (!Object.hasOwn(parameterTypes, type)) throw Error('请选择支持的 Query 参数类型。')
    add(name, 'query', required, type)
  }
  if (parameters.length > 64) throw Error('路径和 Query 参数合计最多 64 项。')
  return parameters
}

function validatedSample(raw) {
  if (raw.length > sampleLimit || new TextEncoder().encode(raw).length > sampleLimit) {
    throw Error('JSON 响应示例最多 64 KiB。')
  }
  let value
  try { value = JSON.parse(raw) }
  catch { throw Error('请输入有效的脱敏 JSON 响应示例。') }
  let remaining = 2048
  function check(node, depth) {
    if (--remaining < 0 || depth > 8) throw Error('请将示例精简到 8 层和 2048 个节点以内。')
    if (Array.isArray(node)) {
      for (const child of node) check(child, depth + 1)
    } else if (object(node)) {
      for (const [key, child] of Object.entries(node)) {
        if (!safeName(key)) throw Error('JSON 响应包含不支持的字段名或保留键。')
        check(child, depth + 1)
      }
    }
  }
  check(value, 0)
  return value
}

function inferRecord(rows, depth = 1) {
  const properties = []
  for (const key of Object.keys(rows[0])) {
    if (sensitive(key) || !rows.every(row => Object.hasOwn(row, key))) continue
    const values = rows.map(row => row[key])
    if (depth < 5 && values.every(object)) {
      const nested = inferRecord(values, depth + 1)
      if (Object.keys(nested.properties).length) properties.push([key, nested])
      continue
    }
    const nonNull = values.filter(value => value !== null)
    const type = typeof nonNull[0]
    if (!['number', 'string', 'boolean'].includes(type) || !nonNull.every(value => typeof value === type)) continue
    if (type === 'number' && !nonNull.every(Number.isFinite)) continue
    const scalar = type === 'number' && nonNull.every(Number.isSafeInteger) ? 'integer' : type
    properties.push([key, { type: nonNull.length === values.length ? scalar : [scalar, 'null'] }])
  }
  return { type: 'object', properties: Object.fromEntries(properties) }
}

function responseSchema(raw, list) {
  let response = validatedSample(raw)
  const path = []
  while (object(response) && !Object.keys(response).some(owned)) {
    const next = wrappers.find(key => Object.hasOwn(response, key) &&
      (object(response[key]) || Array.isArray(response[key])))
    if (!next) break
    path.push(next)
    response = response[next]
  }
  if (list ? !Array.isArray(response) || !response.length || !response.every(object) : !object(response)) {
    throw Error(list ? '请提供至少一条记录的 JSON 数组，可放在 data、records、rows 或 items 等字段内。'
      : '请提供单条 JSON 对象。数组响应请选择「列表」。')
  }
  let schema = inferRecord(list ? response : [response])
  if (!Object.keys(schema.properties).length) throw Error('响应示例需要可映射的文本、数字或布尔字段。')
  if (list) schema = { type: 'array', items: schema }
  for (const key of path.reverse()) schema = { type: 'object', properties: { [key]: schema } }
  return schema
}

function element(tag, properties = {}) {
  return Object.assign(document.createElement(tag), properties)
}

function labeled(textContent, control, className = '') {
  const label = element('label', { className })
  label.append(element('span', { textContent }), control)
  return label
}

/** Convert the sample to schema locally and hand the resulting document to the existing designer. */
export function mountManualApi({ root, load }) {
  const panel = element('details', { className: 'connector-designer' })
  const body = element('div', { className: 'cd-settings' })
  const path = element('input', { type: 'text', maxLength: 512, spellcheck: false, autocomplete: 'off',
    placeholder: '/tenants/{tenantId}/tickets/{ticketId}' })
  const list = element('input', { type: 'checkbox' })
  const response = element('textarea', { rows: 5, maxLength: sampleLimit, spellcheck: false, autocomplete: 'off',
    placeholder: '粘贴虚构或脱敏后的 JSON 响应' })
  const queries = element('div', { className: 'cd-list' })
  const rows = new Map()
  const add = element('button', { type: 'button', className: 'secondary', textContent: '添加 Query 参数' })
  const generate = element('button', { type: 'button', textContent: '生成接口结构' })
  const actions = element('div', { className: 'cd-actions' })
  const status = element('p', { className: 'cd-status', hidden: true })
  status.setAttribute('role', 'status')
  actions.append(add, generate)
  body.append(labeled('GET 路径', path), labeled('列表', list, 'cd-check'), queries,
    labeled('脱敏 JSON 响应示例', response),
    element('p', { className: 'cd-note', textContent: '每条记录请保留租户、员工和单号字段。只将字段结构交给设计器。' }),
    actions, status)
  panel.append(element('summary', { textContent: '没有 OpenAPI 文档？手动配置 GET' }), body)
  root.append(panel)

  const report = (message = '', error = false) => {
    status.textContent = message
    status.hidden = !message
    status.classList.toggle('cd-error', error)
  }
  add.addEventListener('click', () => {
    const name = element('input', { type: 'text', maxLength: 128, autocomplete: 'off', spellcheck: false,
      placeholder: '例如 page' })
    const type = element('select')
    for (const [value, textContent] of Object.entries(parameterTypes)) type.append(element('option', { value, textContent }))
    const required = element('input', { type: 'checkbox' })
    const remove = element('button', { type: 'button', textContent: '移除', className: 'secondary' })
    const row = element('div', { className: 'cd-row' })
    row.append(labeled('参数名', name), labeled('类型', type), labeled('必填', required, 'cd-check'), remove)
    rows.set(row, { name, type, required })
    remove.addEventListener('click', () => {
      rows.delete(row)
      row.remove()
      add.disabled = false
      add.focus()
    })
    queries.append(row)
    add.disabled = rows.size >= parameterLimit
    name.focus()
  })

  generate.addEventListener('click', async () => {
    let spec
    try {
      const route = path.value.trim()
      const query = [...rows.values()].map(({ name, type, required }) =>
        ({ name: name.value.trim(), type: type.value, required: required.checked }))
      const parameters = requestParameters(route, query)
      const schema = responseSchema(response.value, list.checked)
      const get = {
        operationId: list.checked ? 'manualGetRecords' : 'manualGetRecord',
        parameters,
        responses: { '200': { description: '查询结果', content: { 'application/json': { schema } } } },
      }
      spec = { openapi: '3.1.0', info: { title: '手动配置的查询接口', version: '1.0.0' },
        paths: { [route]: { get } } }
    } catch (error) {
      report(error.message, true)
      return
    }
    response.value = ''
    generate.disabled = true
    report('正在读取接口结构…')
    try {
      await load(JSON.stringify(spec))
      report()
    } catch {
      report('设计器无法读取接口结构，请核对路径、参数和返回字段。', true)
    } finally {
      generate.disabled = false
    }
  })
}
