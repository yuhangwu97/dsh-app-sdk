import { inferAuth } from './http-auth.js'
import { reader, scalarType } from './http-import.js'
import { compileFlow, linked, operationService, receiptOperation, safeLabel } from './http-planner.js'
import { httpTemplates } from './http-templates.js'

// Keep original OpenAPI details local. Neither a model nor a file may provide
// the connector's credentials, host grant, approval policy or executable plan.
function title(summary) {
  if (typeof summary !== 'string' || !/^[\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9 _()-]{0,53}$/u.test(summary)) return
  if (/口令|密码|令牌|密钥|凭证|凭据|验证码|秘钥|[a-z\d_-]{32,}/i.test(summary)) return
  if ((summary.match(/[a-z\d_-]+/gi) ?? []).every(safeLabel)) return summary.trim()
}

function naming(operation, doc, request) {
  const { method, path } = request
  const template = httpTemplates.find(item => item.plan.request.method === method && item.plan.request.path === path)
  const summary = title(doc.paths[path][method.toLowerCase()].summary)
  const noun = path.split('/').findLast(s => /^[a-z][a-z_-]*$/i.test(s))
  const key = operation.name.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[.-]/g, '_').toLowerCase()
  const fallback = noun && safeLabel(noun) ? method.toLowerCase() + '_' + noun.replaceAll('-', '_').toLowerCase() : 'http_write'
  const id = /^[a-z][a-z0-9_]{0,47}$/.test(key) && safeLabel(key) && key !== 'demo'
    ? key : template?.id ?? fallback.slice(0, 48)
  const name = summary ?? template?.name ?? id
  return { id, name, template }
}

// The SDK verifies both top-level keys and status, then applies the same
// scoped projection to the dispatch and lookup responses. A matching GET
// URL alone cannot establish this contract.
function contract(doc, step) {
  const resolve = reader(doc)
  const { responses } = doc.paths[step.path][step.method.toLowerCase()]
  const code = ['200', '201', '202'].find(key => responses?.[key])
  if (!code) return
  const root = resolve(resolve(responses[code]).content?.['application/json']?.schema)
  const field = (schema, name) => resolve(schema.properties?.[name])
  for (const name of ['idempotencyKey', 'runId', 'status']) {
    const schema = field(root, name)
    if (scalarType(schema) !== 'string' || schema.writeOnly ||
        (name === 'status' && schema.enum && (!Array.isArray(schema.enum) || !schema.enum.includes('completed')))) return
  }
  return key => scalarType([step.responsePath, key].filter(Boolean).join('.').split('.').reduce(field, root))
}

function checkProof(doc, request, receipt) {
  try {
    const dispatch = contract(doc, request)
    const lookup = contract(doc, receipt.step)
    if (!dispatch || !lookup || request.responsePath !== receipt.step.responsePath) return false
    const owners = Object.values(request.owner)
    return owners.every(key => ['string', 'integer'].includes(dispatch(key))) &&
      [...owners, ...request.outputs.map(o => o.field)].every(key =>
        receipt.fields.includes(key) && dispatch(key) === lookup(key))
  } catch { return false }
}

function discover(operation, provenance, state) {
  const { doc, sources } = provenance.get(operation)
  const receipt = receiptOperation(operation)
  const { plan, warnings } = compileFlow([operation], 0, { order: [0], bindings: [] })
  const { request } = plan
  const { method, owner, params } = request
  const { id, name, template } = naming(operation, doc, request)
  const issues = []
  const hosts = state.connectorHosts ?? []
  const baseURL = operationService(operation)
  if (!baseURL) issues.push('请补充唯一的 HTTPS 服务地址。')
  else if (!hosts.includes(new URL(baseURL).origin) || (hosts.includes('https://example.invalid') && !hosts.includes(baseURL)))
    issues.push('服务地址未获准。')
  const auth = inferAuth(doc, receipt ? [request, receipt.step] : [request], baseURL, state.connectorIssuers)
  warnings.push(...auth.warnings)
  if (!receipt) issues.push('缺少同服务同认证的唯一回执 GET，请声明含 {idempotencyKey} 的路由或 OpenAPI Link。')
  else if (!checkProof(doc, request, receipt))
    issues.push('请核对写入与查回的 idempotencyKey、runId、status、归属和返回字段。')
  if (!Object.values(owner).every(Boolean) || !request.outputs.length ||
      !['tenant', 'user'].every(from => params.some(p => p.from === from)))
    issues.push('需绑定企业和员工，并返回可核验归属和业务单号的单条记录。')
  if (method !== 'POST' && !params.some(p => p.required && [owner.id, owner.id.split('.').at(-1), 'id'].includes(p.name)))
    issues.push('更新或撤销操作缺少与返回单号对应的必填参数。')

  const inputs = params.filter(p => p.from === 'input')
  const fields = new Map()
  for (const p of inputs) {
    // Match an existing template by the exact route, wire parameter and type.
    // Only the local input alias is reused. Never add undocumented parameters.
    const known = template?.plan.request.params.find(q =>
      q.from === 'input' && q.in === p.in && q.name === p.name && q.type === p.type)
    if (known && known.value !== p.value && !inputs.some(q => q.value === known.value)) {
      p.value = known.value
      warnings.push('沿用模板映射 ' + p.value + ' → ' + p.name + '，请核对上一阶段回执。')
    }
    if (fields.has(p.value) && fields.get(p.value).type !== p.type) issues.push('同名输入类型冲突，请拆分参数。')
    fields.set(p.value, { name: p.value, type: p.type, required: p.required || !!fields.get(p.value)?.required })
  }
  if (inputs.some(p => p.in === 'body') && !inputs.some(p => p.in === 'body' && p.required))
    warnings.push('请求体未声明必填字段，请在业务规则中明确映射，避免空提交。')
  const docs = new Set([...sources, ...(provenance.get(receipt)?.sources ?? [])])
  return { operation, id, app: id, connector: id, name, method, fields: [...fields.values()],
    outputs: request.outputs.map(o => o.alias), baseURL, auth, plan,
    sources: [...docs].map(s => s.name), warnings, issues }
}

// Only pair a creation with an undo on the same approved service. Prefer an
// explicit local OpenAPI Link. A generic write or a matching name is not proof.
function undoFor(write, rows) {
  const { request } = write.plan
  const id = request.owner.id
  if (write.method !== 'POST' || !request.outputs.some(o => o.field === id)) return
  const candidates = rows.filter(row => {
    if (row === write || row.baseURL !== write.baseURL) return false
    const undo = row.plan.request
    if (row.method !== 'DELETE' && !(row.method === 'POST' && /\/(?:cancel|undo|void|revoke)$/i.test(undo.path))) return false
    return row.fields.some(f => f.required && [undo.owner.id, 'id'].includes(f.name))
  })
  const declared = candidates.filter(row => linked(write.operation, row.operation).length)
  const pointer = '$response.body#/' + [request.responsePath, id].filter(Boolean).join('/').replaceAll('.', '/')
  const explicit = declared.filter(row => {
    const undo = row.plan.request
    const links = linked(write.operation, row.operation)
    return links.length === 1 && undo.params.some(p => p.from === 'input' && p.required &&
      [undo.owner.id, 'id'].includes(p.name) &&
      [links[0].parameters?.[p.in + '.' + p.name], links[0].parameters?.[p.name]].includes(pointer))
  })
  const matches = declared.length ? explicit : candidates.filter(({ plan: { request: undo } }) => {
    const base = undo.method === 'DELETE' ? undo.path : undo.path.replace(/\/[^/]+$/, '')
    return undo.params.some(p => p.in === 'path' && [undo.owner.id, 'id'].includes(p.name) &&
      base === request.path + '/{' + p.name + '}')
  })
  if (matches.length === 1 && declared.length <= 1 && !matches[0].issues.length) write.compensate = matches[0].app
  else if (declared.length || matches.length) write.warnings.push('补偿候选不唯一或尚未就绪，请手动确认。')
}

export function discoverWrites({ operations, provenance, state }) {
  const rows = operations.filter(op => op.step.method !== 'GET').map(op => discover(op, provenance, state))
  for (const row of rows) {
    if (rows.some(other => other !== row && other.id === row.id))
      row.issues.push('操作编号重复，请为每个系统提供唯一的 operationId。')
  }
  for (const row of rows) if (!row.issues.length) undoFor(row, rows)
  return rows
}
