import { sharedOAuth } from './http-auth.js'
import { httpOperations, identity, reader, safePart, scalarType, suggest } from './http-import.js'

// Keep evidence beside the imported operations, never in the wire plan or model prompt.
const evidence = new WeakMap()
const localProposals = new WeakSet()
const compact = name => name.toLowerCase().replace(/[_.-]/g, '')
const slot = /^\{([A-Za-z_][A-Za-z0-9_-]{0,62})\}$/
const reserved = name => ['runid', 'idempotencykey'].includes(compact(name.split('.').at(-1)))
const inside = (items, index) => Number.isInteger(index) && index >= 0 && index < items.length
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
const prefix = index => '第 ' + (index + 1) + ' 步'

function completePath(step, warnings) {
  const names = new Set()
  if (!step.path.startsWith('/') || step.path.length > 2048) throw Error('请检查路径长度与开头的斜线。')
  for (const part of step.path.slice(1).split('/')) {
    if (step.method === 'GET' && /^(delete|remove|update|create|approve|cancel|submit|execute|revoke|reset)$/i.test(part))
      throw Error('检测到可能写入数据的 GET 请求，请改用明确的写操作。')
    if (/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(part)) continue
    const name = slot.exec(part)?.[1]
    if (!name || !safePart(name) || names.has(name)) throw Error('路径包含不支持的片段或重复占位符。')
    names.add(name)
    if (!step.params.some(p => p.in === 'path' && p.name === name)) {
      step.params.push(suggest('path', name))
      warnings.push('请确认路径参数 ' + name + ' 的类型，文档未声明，已按文本处理。')
    }
  }
  if (step.params.some(p => p.in === 'path' && !names.has(p.name)) || step.params.length > 64)
    throw Error('路径参数与占位符不匹配或参数过多。')
}

// Only the success response selected by http-import may supply projected fields.
function inspect(doc, operation) {
  const { step, warnings } = operation
  const path = doc.paths[step.path]
  const op = path[step.method.toLowerCase()]
  const resolve = reader(doc)
  const success = ['200', '201', '202'].find(key => op.responses?.[key])
  const response = success && resolve(op.responses[success])
  const property = (schema, name) => resolve(schema.properties[name])
  let schema = response?.content?.['application/json']?.schema
  if (schema) {
    schema = resolve(schema)
    if (step.responsePath) schema = step.responsePath.split('.').reduce(property, schema)
    if (step.list) schema = resolve(schema.items)
  }
  const projected = step.outputs.map(o => o.field.split('.').reduce(property, schema))
  const types = projected.map(scalarType)
  // Enumerations can help an administrator choose the actual wire value.
  // Keep them alongside the local evidence, never in the model outline.
  const choices = projected.map(field => Array.isArray(field.enum) ? field.enum.slice(0, 64)
    .filter(x => ['string', 'number', 'boolean'].includes(typeof x) && /^[\p{L}\p{N} _.+-]{1,48}$/u.test(String(x))).map(String) : [])
  const links = []
  if (plain(response?.links)) {
    for (const raw of Object.values(response.links).slice(0, 64)) {
      try {
        const link = resolve(raw)
        if (link.server || !!link.operationId === !!link.operationRef) continue
        links.push(link)
      } catch { warnings.push('已忽略无法在文档内解析的 OpenAPI Link。') }
    }
  }
  return {
    doc, types, choices, links, operationId: op.operationId,
    ref: '#/paths/' + step.path.replaceAll('~', '~0').replaceAll('/', '~1') + '/' + step.method.toLowerCase(),
    security: Object.hasOwn(op, 'security') ? op.security : doc.security,
    servers: op.servers ?? path.servers ?? doc.servers,
  }
}

export function outputChoices(operation, alias) {
  const index = operation.step.outputs.findIndex(o => o.alias === alias)
  return evidence.get(operation)?.choices[index] ?? []
}

export function sameService(left, right) {
  const a = evidence.get(left), b = evidence.get(right)
  const same = (x, y) => x === y || JSON.stringify(x) === JSON.stringify(y)
  if (a.doc !== b.doc || !same(a.servers, b.servers)) return false
  return same(a.security, b.security) || (left.step.method === 'GET' && right.step.method === 'GET' &&
    sharedOAuth(a.doc, a.security, b.security))
}

// A document can hint at a service. Only the host's explicit allowlist can enable it.
export function operationService(op) {
  const { servers } = evidence.get(op)
  const url = Array.isArray(servers) && servers.length === 1 && servers[0]?.url
  if (typeof url !== 'string' || !/^https:\/\/[^\s@?#\\{}]+$/.test(url)) return ''
  const parsed = URL.parse(url)
  return parsed && (parsed.href === url || parsed.origin === url) ? parsed.href.replace(/\/$/, '') : ''
}

export function canChain(left, right) {
  if (sameService(left, right)) return true
  if (left.step.method !== 'GET' || right.step.method !== 'GET') return false
  const a = operationService(left), b = operationService(right)
  return Boolean(a && b && a !== b)
}

export function linked(source, target) {
  // Link names and local JSON pointers have meaning only in their original document.
  if (evidence.get(source).doc !== evidence.get(target).doc) return []
  const { operationId, ref } = evidence.get(target)
  return evidence.get(source).links.filter(link => {
    if (link.operationId) return link.operationId === operationId
    try { return decodeURIComponent(link.operationRef) === ref }
    catch { return false }
  })
}

// A receipt is a host lookup after a write, never a selectable step or a model action.
function receiptRoute(step) {
  if (step.list || step.params.some(p => p.in !== 'path' && p.required)) return
  const names = new Set()
  const path = step.path.replace(/\{([^}]+)\}/g, (_, name) => {
    const actor = identity(name)
    const key = actor ? actor + 'Id' : ['idempotencyKey', 'runId'].find(k => compact(k) === compact(name))
    if (!key || names.has(key)) names.add(null)
    names.add(key)
    return '{' + key + '}'
  })
  if (!names.has(null) && names.has('idempotencyKey')) return path
}

function receiptFor(op, receipts) {
  const candidates = receipts.filter(r => sameService(op, r.operation))
  const explicit = candidates.filter(r => linked(op, r.operation).length)
  const route = op.step.path.replace(/\{([^}]+)\}/g, (match, name) => identity(name) ? '{' + identity(name) + 'Id}' : match)
  const matches = explicit.length ? explicit : candidates.filter(r => {
    const base = r.path.match(/^(.*?)\/receipts?\//i)?.[1]
    return base !== undefined && (base === route || route.startsWith(base + '/'))
  })
  if (matches.length === 1) return matches[0]
}

// Keep the original GET local for contract and credential checks. Only the
// normalized receipt path is serialized to the runtime plan.
export function receiptOperation(op) {
  return evidence.get(op).receipt?.operation
}

export function analyzeDocument(doc) {
  const operations = [], warnings = [], receipts = []
  const ids = new Map()
  const imported = httpOperations(JSON.stringify(doc))
  for (const [index, entry] of imported.entries()) {
    try {
      const operation = { name: entry.name, ...entry.read() }
      const { step, warnings: notes } = operation
      completePath(step, notes)
      const meta = inspect(doc, operation)
      evidence.set(operation, meta)
      const id = meta.operationId
      if (typeof id === 'string' && id) {
        if (ids.has(id)) {
          // A duplicate operationId must never resolve to the first matching operation.
          meta.operationId = ids.get(id).operationId = undefined
          warnings.push('发现重复的 operationId，已停用该名称的 Link。')
        } else ids.set(id, meta)
      } else meta.operationId = undefined
      if (step.method === 'GET' && step.params.some(p => reserved(p.name))) {
        const path = receiptRoute(step)
        if (path) receipts.push({ operation, path })
        else warnings.push('已跳过含运行编号或幂等键且无法作为回执的查询。')
        continue
      }
      const missing = ['tenant', 'user', 'id'].filter(key => !step.owner[key])
      const labels = { tenant: '企业', user: '员工', id: '业务单号' }
      if (missing.length) notes.push('请在响应映射中补齐' + missing.map(k => labels[k]).join('、') + '字段。')
      if (!step.outputs.length) notes.push('请至少选择一个可输出的业务字段。')
      if (step.method !== 'GET' && !['tenant', 'user'].every(from => step.params.some(p => p.from === from)))
        notes.push('写操作需同时绑定当前企业和员工，请核对请求参数。')
      operations.push(operation)
    } catch (error) {
      warnings.push('文档第 ' + (index + 1) + ' 个操作已跳过。' + error.message)
    }
  }
  for (const op of operations.filter(op => op.step.method !== 'GET')) {
    const receipt = receiptFor(op, receipts)
    if (receipt) evidence.get(op).receipt = receipt
    else op.warnings.push('未找到唯一匹配的回执 GET，请填写含 {idempotencyKey} 的回执路径。')
  }
  if (!operations.length) throw Error(warnings[0] ?? '未找到可作为业务请求的操作。')
  return { operations, warnings }
}

function references(links, to, row) {
  if (!links.length) return []
  const qualified = row.in + '.' + row.name
  const unique = to.params.filter(p => p.name === row.name).length === 1
  return links.flatMap(link => {
    if (!plain(link.parameters)) return []
    if (Object.hasOwn(link.parameters, qualified)) return [link.parameters[qualified]]
    if (unique && Object.hasOwn(link.parameters, row.name)) return [link.parameters[row.name]]
    return []
  })
}

// A generic id can identify the same collection's child resource, not an arbitrary {id}.
function reason(from, to, row, column, refs) {
  if (refs.length) {
    const pointer = [from.responsePath, column.field].filter(Boolean).join('.').replaceAll('.', '/')
    // The runtime iterates lists. An expression selecting array index 0 is not an iteration.
    if (!from.list && refs.includes('$response.body#/' + pointer)) return 'OpenAPI Link'
    return
  }
  const wanted = compact(row.name), field = compact(column.field)
  const parent = from.path + '/{' + row.name + '}'
  if (row.in === 'path' && (to.path === parent || to.path.startsWith(parent + '/')) &&
      wanted === 'id' && field === 'id') return '同一资源的详情路径'
  if (/^(id|key|code|uuid|name|title|status|state|priority|type|value|page|size|limit|offset|cursor|sort|filter|search|q)$/.test(wanted)) return
  if (wanted !== field && (field !== 'id' || wanted !== compact(from.path.split('/').at(-1)).replace(/s$/, '') + 'id')) return
  if (from.params.some(p => p.from === 'input' && compact(p.name) === wanted)) return
  return wanted === field ? '字段名匹配' : '资源名称与单号匹配'
}

// Extend the same document evidence to explicitly approved writes. Only
// one type-compatible business field can prefill each required input.
export function writeSource(source, target, input, available) {
  if (!source || !target.operation || !evidence.has(source) || !evidence.has(target.operation))
    return available.includes(input.name) ? input.name : undefined
  const from = source.step
  const to = target.plan.request
  const params = to.params.filter(p => p.from === 'input' && p.value === input.name)
  if (params.length !== 1) return
  const param = params[0]
  const refs = references(linked(source, target.operation), to, param)
  const { types } = evidence.get(source)
  const matches = from.outputs.filter((column, index) => {
    if (!available.includes(column.alias) || identity(column.field, from.owner) || reserved(column.field)) return false
    if (input.type !== types[index] && !(input.type === 'number' && types[index] === 'integer')) return false
    if (refs.length) return !!reason(from, to, param, column, refs)
    return input.name === column.alias || !!reason(from, to, param, column, refs)
  })
  if (matches.length === 1) return matches[0].alias
}

function matches(source, target, optional) {
  const from = source.step, to = target.step
  if (from.method !== 'GET' || to.method !== 'GET' || !canChain(source, target)) return []
  const { types } = evidence.get(source)
  const links = linked(source, target)
  const found = []
  for (const [param, row] of to.params.entries()) {
    if (row.from !== 'input' || !['path', 'query'].includes(row.in) || reserved(row.name) || identity(row.name, to.owner)) continue
    const refs = references(links, to, row)
    if (!row.required && !optional && !refs.length) continue
    for (const [output, column] of from.outputs.entries()) {
      if (row.type !== types[output] && !(row.type === 'number' && types[output] === 'integer')) continue
      const why = reason(from, to, row, column, refs)
      if (!sameService(source, target) && !refs.length && compact(row.name) === 'id') continue
      if (!why || identity(column.field, from.owner) || identity(column.alias, from.owner) ||
          !safePart(column.alias) || reserved(column.alias) || reserved(column.field)) continue
      found.push({ param, output, why })
    }
  }
  return found
}

export function suggestFlow(operations, target) {
  if (!inside(operations, target)) throw Error('请先选择文档中的目标接口。')
  const order = [], bindings = [], warnings = new Set()
  const selected = new Set([target]), visiting = new Set()
  const links = new Map(), carriesList = new Set()
  // Resolve each parameter separately. A customer lookup and an entitlement
  // lookup can both feed one request, without an invented edge between them.
  function visit(index) {
    if (links.has(index)) return
    const current = operations[index]
    const options = new Map()
    visiting.add(index)
    for (const [source, op] of operations.entries()) {
      if (visiting.has(source)) continue
      for (const edge of matches(op, current, false)) {
        if (!options.has(edge.param)) options.set(edge.param, [])
        options.get(edge.param).push({ ...edge, source })
      }
    }
    const accepted = [], parents = new Set()
    // Resolve explicit links first and favor inputs in the order in the document.
    for (const [param, candidates] of [...options].sort(([a], [b]) => a - b)) {
      const explicit = candidates.filter(item => item.why === 'OpenAPI Link')
      const best = explicit.length ? explicit : candidates
      const name = current.step.params[param].name
      if (best.length !== 1) {
        warnings.add(name + ' 有多个候选来源，暂留员工输入，请在画布上选择。')
        continue
      }
      const { source, output } = best[0]
      if (!selected.has(source)) {
        if (selected.size >= 6 || [...selected].some(id => !canChain(operations[id], operations[source]))) {
          warnings.add(name + ' 的前置接口超出范围或认证不兼容，需手动核对。')
          continue
        }
        if (operations[source].step.list && [...selected].some(id => id !== target && operations[id].step.list)) {
          warnings.add('只允许一个前置列表，已保留 ' + name + ' 供员工填写。')
          continue
        }
        selected.add(source)
        visit(source)
      }
      if (carriesList.has(source) && [...parents].some(id => id !== source && carriesList.has(id))) {
        warnings.add('无法自动合并两个含列表的分支，请手动核对 ' + name + '。')
        continue
      }
      parents.add(source)
      accepted.push({ source, param, output })
    }
    visiting.delete(index)
    if (current.step.list || [...parents].some(id => carriesList.has(id))) carriesList.add(index)
    links.set(index, accepted)
  }
  function append(index) {
    if (order.includes(index)) return
    const inputs = links.get(index)
    for (const { source } of inputs) append(source)
    const step = order.push(index) - 1
    for (const { source, param, output } of inputs) {
      const pos = order.indexOf(source)
      bindings.push({ step, param, output, ...(pos !== step - 1 && { source: pos }) })
    }
  }
  visit(target)
  append(target)
  const result = { order, bindings, warnings: [...warnings] }
  localProposals.add(result)
  return result
}

// Treat a proposal as indices only. Rebuild the request from the local document even for local suggestions.
export function compileFlow(operations, target, proposal) {
  const { order, bindings } = proposal ?? {}
  const local = localProposals.has(proposal)
  if (!plain(proposal) || Object.keys(proposal).some(k => k !== 'order' && k !== 'bindings' && !(local && k === 'warnings')) ||
      !Array.isArray(order) || !order.length || order.length > 6 || order.at(-1) !== target ||
      !order.every(i => inside(operations, i)) || new Set(order).size !== order.length ||
      !Array.isArray(bindings) || bindings.length > (order.length - 1) * 64)
    throw Error('流程包含无效步骤、未知配置或改变了目标接口。')
  const ops = order.map(i => operations[i])
  const chain = ops.map(op => structuredClone(op.step))
  const systems = []
  for (const [i, op] of ops.entries()) {
    let slot = systems.findIndex(source => sameService(source, op))
    if (slot === -1) {
      if (systems.some(source => !canChain(source, op))) throw Error('不同系统必须有唯一的 HTTPS 地址，请分别核对各系统的认证。')
      slot = systems.push(op) - 1
    }
    if (slot) chain[i].service = 'service' + (slot + 1)
  }
  const request = chain.at(-1)
  if (chain.length > 1 && chain.some(s => s.method !== 'GET')) throw Error('写操作必须独立配置。')
  if (chain.slice(0, -1).filter(s => s.list).length > 1) throw Error('只允许一个前置列表。')
  const warnings = local ? [...proposal.warnings] : []
  const links = []
  const edges = new Map()
  const parents = chain.map(() => new Set())
  const consumed = new Set()
  for (const binding of bindings) {
    if (!plain(binding) || Object.keys(binding).some(k => !['step', 'param', 'output', 'source'].includes(k)))
      throw Error('只支持按步骤和参数序号映射，不接受额外配置。')
    const { step, param, output, source = step - 1 } = binding
    if (!inside(chain, step) || !inside(chain, source) || source >= step ||
        !inside(chain[step].params, param) || !inside(chain[source].outputs, output))
      throw Error('映射引用了不存在的步骤、参数或输出。')
    const key = source + '-' + step
    if (!edges.has(key)) edges.set(key, matches(ops[source], ops[step], true))
    const edge = edges.get(key).find(e => e.param === param && e.output === output)
    const row = chain[step].params[param]
    if (!edge || row.from !== 'input')
      throw Error(prefix(step) + '的映射重复、类型不匹配或没有可核实的依赖关系。')
    const column = chain[source].outputs[output]
    row.from = 'previous'
    row.value = column.alias
    row.required = true
    if (source !== step - 1) row.sourceStep = source + 1
    parents[step].add(source)
    consumed.add(source)
    links.push(prefix(source) + ' ' + column.field + (chain[source].list ? '（逐项）' : '') +
      ' → ' + prefix(step) + ' ' + row.in + '.' + row.name + ' · ' + edge.why)
  }
  if (consumed.size !== chain.length - 1) throw Error('检测到未向目标提供数据的孤立节点。')
  const containsList = new Set()
  for (const [i, sources] of parents.entries()) {
    if (i && !sources.size) chain[i].independent = true
    const lists = [...sources].filter(n => containsList.has(n))
    if (lists.length > 1) throw Error('请避免同时合并多路列表数据。')
    if (lists.length || chain[i].list) containsList.add(i)
  }
  ops.forEach((op, index) => {
    for (const note of op.warnings) warnings.push(prefix(index) + ' · ' + note)
  })
  const plan = { request }
  if (chain.length > 1) plan.steps = chain.slice(0, -1)
  if (request.method !== 'GET') {
    plan.receiptPath = evidence.get(ops[0]).receipt?.path ?? ''
    if (plan.receiptPath) links.push('按幂等键核验回执 · GET ' + plan.receiptPath + '，请确认与写入响应结构一致。')
  }
  return { plan, warnings, links, systems }
}

// Match connector-assist's structural allowlist before any upload. Preserve indices or fail the whole outline.
export const safeLabel = text => safePart(compact(text)) &&
  !/(?:email|phone|mobile|address|idcard|identitynumber|ssn|bankaccount|creditcard|internalnote)/i.test(compact(text)) &&
  !/(?:^sk[-_]|^gh[pousr]_|^eyJ|^[a-f\d-]{32,}$|\d{6}|bearer|oauth|^basic$|signature|clientkey|session|accessticket)/i.test(text)

export function modelOutline(operations) {
  return operations.map((op, index) => {
    const { method, path, list } = op.step
    const { types } = evidence.get(op)
    const name = /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(op.name) && safeLabel(op.name) ? op.name : ''
    const params = op.step.params.map(({ name, in: location, type, from, required }) =>
      ({ name, in: location, type, from, required }))
    const outputs = op.step.outputs.map(({ field, alias }, i) => ({ field, alias, type: types[i] }))
    const safePath = path.slice(1).split('/').every(part => slot.test(part) ||
      (/^(?:[A-Za-z_][A-Za-z0-9_-]{0,62}|v\d{1,3}(?:\.\d{1,3}){1,2})$/i.test(part) && safeLabel(part)))
    if (method !== 'GET' || !safePath || !params.every(p => safeLabel(p.name)) ||
        !outputs.length || !outputs.every(o => o.type && safeLabel(o.field) && safeLabel(o.alias)))
      throw Error('第 ' + (index + 1) + ' 个接口缺少业务输出，或含不适合上传的标识。请精简文档或继续本地配置。')
    return { name, method, path, params, outputs, list }
  })
}
