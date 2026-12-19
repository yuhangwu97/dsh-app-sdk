// Parse only local data. Never copy servers, credentials, defaults, examples or arbitrary expressions.
export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
export const types = ['string', 'integer', 'number', 'boolean']
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const normal = value => value.toLowerCase().replace(/[_.-]/g, '')
const forbidden = new Set(['prototype', '_method', ...Object.getOwnPropertyNames(Object.prototype).map(name => name.toLowerCase())])
export const safePart = key => /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(key) && !forbidden.has(key.toLowerCase()) &&
  !/(?:password|passwd|passphrase|secret|apikey|accesskey|privatekey|token|credential|authentication|authorization|cookie|sessionid|^auth$)|pwd(?:id|hash|key|value)?$/.test(normal(key))
export const safeHeader = name => /^(?:X-(?:Business-[a-z][a-z0-9-]*|App-[a-z][a-z0-9-]*|Region|Channel|Locale|Client-Version|API-Version)|Accept-Language|If-Match)$/i.test(name)

export function identity(field, owner) {
  const parts = field.split('.')
  const leaf = parts.at(-1)
  const key = normal(/^(id|key|code|slug|uuid)$/i.test(leaf) ? parts.slice(-2).join('') : leaf)
  if (/^(tenant|org|organisation|organization|company|workspace)(id|key|code|slug|uuid)?$/.test(key)) return 'tenant'
  if (/^(user|reader|employee|staff|member|principal|subject|person|owner|account)(id|key|code|slug|uuid)?$/.test(key)) return 'user'
  if (owner && normal(field) === normal(owner.tenant)) return 'tenant'
  if (owner && normal(field) === normal(owner.user)) return 'user'
}

const aliasOf = field => field.replace(/[.-]/g, '_').slice(0, 63)
export function suggest(location, name, type = 'string', required = true) {
  const binding = location === 'header' ? name.replace(/^x-(?:business|app)-/i, '') : name
  if (location === 'body' || location === 'query') {
    const key = normal(binding.split('.').at(-1))
    const special = ['idempotencyKey', 'runId'].find(source => normal(source) === key)
    if (special) return { in: location, name, type: 'string', required: true, from: special }
  }
  const from = identity(binding) ?? 'input'
  return { in: location, name, type, required, from, ...(from === 'input' && { value: aliasOf(name) }) }
}

function documentOf(text) {
  if (text.length > 1024 * 1024) throw Error('请将文档精简到 1 MB 以内。')
  try { return JSON.parse(text) }
  catch { throw Error('请粘贴或选择有效的 JSON 文件。') }
}

export function reader(document) {
  let remaining = 4096
  return function resolve(node) {
    for (let i = 0; i <= 8; i++) {
      if (--remaining < 0) throw Error('展开后的字段过多，请精简文档。')
      if (!object(node)) throw Error('请检查接口定义中的参数、请求体和响应结构。')
      if (!Object.hasOwn(node, '$ref')) return node
      const ref = node.$ref
      if (typeof ref !== 'string' || !ref.startsWith('#/components/') || ref.length > 512)
        throw Error('仅能引用当前文档的 components。')
      node = document
      for (const key of ref.slice(2).split('/')) {
        if (!object(node) || !Object.hasOwn(node, key)) throw Error('当前文档的组件引用不存在。')
        node = node[key]
      }
    }
    throw Error('组件引用层数过多，请检查循环引用。')
  }
}

export function scalarType(schema) {
  const available = [schema.type].flat().filter(type => type !== 'null')
  return available.length === 1 && types.includes(available[0]) ? available[0] : undefined
}

function responseFields(schema, resolve) {
  const wrappers = ['data', 'payload', 'result', 'records', 'items', 'rows', 'list', 'results', 'content', 'page']
  const path = []
  let row = resolve(schema)
  while (path.length < 8 && object(row.properties) && !Object.keys(row.properties).some(key => identity(key))) {
    const next = wrappers.find(name => {
      if (!Object.hasOwn(row.properties, name)) return false
      const child = resolve(row.properties[name])
      return !child.writeOnly && (object(child.properties) || child.type === 'array')
    })
    if (!next) break
    path.push(next)
    row = resolve(row.properties[next])
  }
  const list = row.type === 'array'
  if (list) row = resolve(row.items)
  const fields = []
  function collect(parent, prefix = []) {
    for (const [name, raw] of Object.entries(parent.properties ?? {})) {
      const child = resolve(raw)
      if (!safePart(name) || child.writeOnly || ['idempotencykey', 'runid'].includes(normal(name))) continue
      const parts = [...prefix, name]
      const field = parts.join('.')
      if (field.length > 128) continue
      if (scalarType(child)) fields.push(field)
      else if (object(child.properties) && parts.length < 5) collect(child, parts)
    }
  }
  collect(row)
  const business = fields.filter(field => !identity(field))
  const ids = business.filter(field => /id$/i.test(field))
  const owner = {
    tenant: fields.find(field => identity(field) === 'tenant') ?? '',
    user: fields.find(field => identity(field) === 'user') ?? '',
    id: business.find(field => field === 'id') ?? (ids.length === 1 ? ids[0] : ''),
  }
  // Require explicit selection for fields that might contain personal or internal information.
  const outputs = business
    .filter(field => !/email|phone|mobile|address|idcard|identitynumber|ssn|bankaccount|creditcard|internalnote/.test(normal(field)))
    .slice(0, 16).map(field => ({ field, alias: aliasOf(field), transform: 'keep' }))
  return { fields, response: { responsePath: path.join('.'), list, owner, outputs } }
}

export function sampleSchema(sample) {
  let remaining = 2048
  function shape(value, depth) {
    if (--remaining < 0 || depth > 14) throw Error('请使用更小的脱敏响应样例。')
    if (Array.isArray(value)) {
      if (!value.length) return {}
      return { type: 'array', items: shape(value[0], depth + 1) }
    }
    if (!object(value)) return { type: value === null ? 'null' : typeof value }
    const entries = Object.entries(value).filter(([name]) => safePart(name))
    return { type: 'object', properties: Object.fromEntries(entries.map(([name, child]) => [name, shape(child, depth + 1)])) }
  }
  return shape(sample, 0)
}

export function sampleFields(text) {
  const result = responseFields(sampleSchema(documentOf(text)), reader({}))
  if (!result.fields.length) throw Error('未找到可用字段，请提供一条含归属字段和业务值的非空记录。')
  return result
}

function importedStep(document, item, op, method, path) {
  const resolve = reader(document)
  const warnings = new Set()
  const parameters = new Map()
  const add = row => {
    parameters.set(row.in + ':' + row.name, row)
    if (parameters.size > 64) throw Error('单个步骤最多支持 64 个参数。')
  }
  for (const source of [item.parameters, op.parameters]) {
    if (source === undefined) continue
    if (!Array.isArray(source)) throw Error('请检查 parameters 数组。')
    for (const raw of source) {
      const param = resolve(raw)
      const location = param.in
      if (location === 'header' && /^(?:authorization|x-api-key|x-access-token|idempotency-key|x-run-id|content-type)$/i.test(param.name)) {
        warnings.add('系统请求头已交给宿主管理，请单独确认认证方式。')
        continue
      }
      const type = param.schema && scalarType(resolve(param.schema))
      if (!type || !['path', 'query', 'header'].includes(location) || typeof param.name !== 'string' ||
          !safePart(param.name) || (location === 'header' && !safeHeader(param.name))) {
        if (param.required || location === 'path') throw Error('存在不支持的必填参数，请检查参数类型、名称与请求头。')
        warnings.add('已跳过不受支持的可选参数。')
        continue
      }
      add(suggest(location, param.name, type, location === 'path' || Boolean(param.required)))
    }
  }
  if (op.requestBody) {
    const body = resolve(op.requestBody).content?.['application/json']?.schema
    if (!body || method === 'GET') throw Error('只支持写操作的 JSON 对象请求体。')
    function collect(schema, prefix = []) {
      if (!object(schema.properties)) throw Error('请提供含 properties 的 JSON 请求体结构。')
      for (const [name, raw] of Object.entries(schema.properties)) {
        const child = resolve(raw)
        if (child.readOnly) continue
        const required = Array.isArray(schema.required) && schema.required.includes(name)
        const parts = [...prefix, name]
        const field = parts.join('.')
        const type = scalarType(child)
        if (!safePart(name) || field.length > 128 || parts.length > 5 || (!type && !object(child.properties))) {
          if (required) throw Error('请求体含必填数组、敏感字段或无法映射的结构。')
          warnings.add('已跳过不受支持的可选请求体字段。')
          continue
        }
        if (type) add(suggest('body', field, type, required))
        else collect(child, parts)
      }
    }
    collect(resolve(body))
  }
  const status = ['200', '201', '202'].find(key => op.responses?.[key])
  const response = status && resolve(op.responses[status]).content?.['application/json']?.schema
  const { fields, response: mapping } = responseFields(response ?? {}, resolve)
  if (mapping.list && method !== 'GET') throw Error('写操作必须返回单条可核验的记录。')
  if (!fields.length) warnings.add('缺少可识别的 JSON 响应，请补充返回字段。')
  if (mapping.outputs.length === 16) warnings.add('已达到输出字段上限，请检查并精简。')
  return { step: { method, path, params: [...parameters.values()], ...mapping }, fields, warnings: [...warnings] }
}

export function httpOperations(text, onDocument) {
  const doc = documentOf(text)
  if (!/^3\.[01]\.\d+$/.test(doc?.openapi) || !object(doc.paths)) throw Error('需要 OpenAPI 3.0 或 3.1 的 JSON 文档。')
  const operations = []
  for (const [path, item] of Object.entries(doc.paths)) {
    if (!object(item)) continue
    for (const method of methods) {
      const op = item[method.toLowerCase()]
      if (!object(op)) continue
      if (operations.length >= 500) throw Error('请将文档精简到 500 个操作以内。')
      const name = typeof op.operationId === 'string' ? op.operationId.slice(0, 80) : ''
      operations.push({ method, path, name, read: () => importedStep(doc, item, op, method, path) })
    }
  }
  if (!operations.length) throw Error('未找到支持的 HTTP 操作。')
  onDocument?.(doc)
  return operations
}
