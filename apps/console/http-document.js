import { completeSample, declarations, documentLines, fieldRow, fieldSection, tableSchema } from './http-irregular.js'
import { identity, methods, safeHeader, safePart, sampleSchema, types } from './http-import.js'

const string = value => typeof value === 'string' ? value : ''
const rows = value => Array.isArray(value) ? value.filter(row => row && !row.disabled) : []
const origin = /^(?:https?:\/\/[^/?#\s\\]+|\{\{[\w.-]+\}\})(?=\/)/i
const required = text => /(?:\brequired\b|必填|必选)/i.test(text) && !/(?:\bnot required\b|非必填|不必填)/i.test(text)

function parse(text) {
  let doc
  try { doc = JSON.parse(text) }
  catch { throw Error('无法解析 JSON，请检查接口文档和请求、响应样例的 JSON 格式。') }
  function check(value, depth) {
    if (!value || typeof value !== 'object') return
    if (depth > 64) throw Error('文档嵌套过深，请先精简。')
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:__proto__|constructor|prototype|_method)$/i.test(key)) throw Error('文档含不允许的字段名。')
      if (key === '$ref' && !string(child).startsWith('#/components/')) throw Error('仅支持当前文档的 components 引用。')
      check(child, depth + 1)
    }
  }
  check(doc, 0)
  return doc
}

// Materialize a security scheme per operation, so folder and request overrides survive import.
// Never carry over a credential value or resolve a variable from the collection.
function authDeclared({ auth, headers }) {
  return !!auth?.type || headers.some(row => /^(authorization|x-api-key|x-access-token)$/i.test(row.key))
}

function security(schemes, { auth, headers, url }, warnings) {
  const detected = header => headers.some(row => string(row.key).toLowerCase() === header)
  let kind = string(auth?.type).toLowerCase()
  if (!kind) {
    const authorization = headers.find(row => /^authorization$/i.test(row.key))
    kind = string(authorization?.value).match(/^(bearer|basic)\b/i)?.[1].toLowerCase() ||
      ['x-api-key', 'x-access-token'].find(detected)
  }
  if (kind === 'apikey' && auth.in === 'header' && /^x-(?:api-key|access-token)$/i.test(auth.key))
    kind = string(auth.key).toLowerCase()
  let scheme
  let scopes = []
  if (kind === 'bearer' || kind === 'basic') scheme = { type: 'http', scheme: kind }
  if (kind === 'x-api-key' || kind === 'x-access-token') scheme = { type: 'apiKey', in: 'header', name: kind }
  if (kind === 'oauth2' && auth.grant === 'client_credentials') {
    const endpoint = string(auth.tokenUrl)
    const base = endpoint.match(origin)?.[0]
    const tokenUrl = endpoint.replace(origin, '')
    // Do not silently change a separate authorization server into a same-origin token request.
    if ((!base || base === url.match(origin)?.[0]) &&
        /^\/(?:(?:oauth2?|v\d+(?:\.\d+)?|connect|protocol|openid-connect)\/){0,5}token$/i.test(tokenUrl)) {
      const scope = string(auth.scope).trim()
      if (scope && scope.length <= 256 && scope.split(/\s+/).every(s => s.split(/[.:]/).every(safePart)))
        scopes = scope.split(/\s+/)
      else if (scope) warnings.add('权限范围含变量或特殊字符，请手动核对 Scope。')
      scheme = { type: 'oauth2', flows: { clientCredentials: { tokenUrl, scopes: Object.fromEntries(scopes.map(s => [s, ''])) } } }
    }
  }
  if (!scheme) {
    warnings.add('部分接口未识别到支持的认证方式，请核对认证和令牌地址。')
    return []
  }
  const key = Object.keys(schemes).find(name => JSON.stringify(schemes[name]) === JSON.stringify(scheme)) ||
    'auth' + (Object.keys(schemes).length + 1)
  schemes[key] = scheme
  return [{ [key]: scopes }]
}

function postmanAuth(auth, inherited) {
  if (!auth || auth.type === 'inherit') return inherited
  const attrs = rows(auth.type === 'oauth2' ? auth.oauth2 : auth.type === 'apikey' ? auth.apikey : [])
  const get = key => string(attrs.find(entry => entry.key === key)?.value)
  return { type: auth.type, key: get('key'), in: get('in'), grant: get('grant_type'),
    tokenUrl: get('accessTokenUrl') || get('tokenUrl'), scope: get('scope') }
}

function* postman(folder, inherited, warnings) {
  const auth = postmanAuth(folder.auth, inherited)
  if (folder.event?.length) warnings.add('已忽略 Postman 脚本，请核对需要动态计算的参数。')
  for (const item of rows(folder.item)) {
    if (item.item) {
      yield* postman(item, auth, warnings)
      continue
    }
    if (item.event?.length) warnings.add('已忽略 Postman 脚本，请核对需要动态计算的参数。')
    const req = typeof item.request === 'string' ? { url: item.request, method: 'GET' } : item.request
    if (!req) continue
    const target = req.url
    let url = string(target) || string(target?.raw)
    if (!url && target?.path) {
      const parts = target.path
      const host = Array.isArray(target.host) ? target.host.join('.') : string(target.host)
      const port = string(target.port)
      const base = /^(?:http|https)$/i.test(target.protocol) && /^[\w.-]+$/.test(host) && (!port || /^\d+$/.test(port))
        ? target.protocol + '://' + host + (port ? ':' + port : '') : ''
      url = base + '/' + (Array.isArray(parts) ? parts.map(p => string(p?.value ?? p)).join('/') : string(parts).replace(/^\//, ''))
    }
    const body = req.body?.disabled ? null : req.body
    if (body?.mode && body.mode !== 'raw') {
      warnings.add('已跳过非 JSON 请求体的操作，请使用 raw JSON。')
      continue
    }
    const saved = rows(item.response).find(row => [200, 201, 202].includes(row.code) && /^\s*[\[{]/.test(string(row.body)))
    const headers = typeof req.header === 'string' ? headerLines(req.header) : rows(req.header)
    yield { method: req.method, url, headers, query: Array.isArray(target?.query) ? rows(target.query) : undefined,
      auth: postmanAuth(req.auth, auth), body: string(body?.raw), response: string(saved?.body) }
  }
}

function headerLines(text) {
  const headers = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([\w-]+)\s*[:：]\s*(.*)$/)
    if (match) headers.push({ key: match[1], value: match[2] })
  }
  return headers
}

// Read literal HTTP headings and JSON blocks only. Free text, code and URLs are never executed.
function* markdown(text) {
  const defaults = { headers: [], auth: {} }
  let current = defaults
  let section = ''
  const lines = documentLines(text)
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    const heading = line.match(/^(?:\d+[.)、]\s*)?(?:接口\s*[:：]?\s*)?([a-z]+)\s+((?:\/|https?:\/\/|\{\{[\w.-]+\}\}\/)[^\s|]*)/i)
    if (heading) {
      if (current.url) yield current
      current = { method: heading[1], url: heading[2], headers: [...defaults.headers], auth: { ...defaults.auth }, queryFields: [], responseFields: [] }
      section = ''
      continue
    }
    const label = fieldSection(line, current.method)
    if (label) {
      section = label.section
      line = label.rest
    }
    if (current.url && /^[\[{]/.test(line)) {
      // Track the outer JSON boundary even when an inner object closes on its own line.
      const block = []
      let depth = 0
      do {
        block.push(line)
        for (const [token] of line.matchAll(/"(?:\\.|[^"\\])*"|[\[\]{}]/g)) {
          if (token === '[' || token === '{') depth++
          if (token === ']' || token === '}') depth--
        }
        if (depth > 0) line = lines[++i]
      } while (depth > 0 && line !== undefined)
      const key = section === 'body' && current.method.toUpperCase() !== 'GET' ? 'body' : 'response'
      current[key] ??= block.join('\n')
      section = ''
      continue
    }
    if (current.url && line) {
      let consumed = false
      for (const part of declarations(line)) {
        const param = fieldRow(part)
        if (!param) continue
        const location = section === 'response' ? 'response' : param.where || section
        const fields = location === 'response' ? current.responseFields :
          location === 'query' ? current.queryFields : ['header', 'headers'].includes(location) ? current.headers : null
        if (fields) {
          if (fields.length >= 256) throw Error('字段表过长，请仅保留需要映射的字段。')
          fields.push(param)
          consumed = true
        }
      }
      if (consumed) continue
    }
    const header = headerLines(line)[0]
    if (header && (section === 'headers' || /^(?:authorization|x-api-key|x-access-token)$/i.test(header.key))) {
      current.headers.push(header)
    }
    const auth = line.match(/^(?:认证方式|认证|鉴权方式|鉴权|auth(?:entication)?)\s*[:：]\s*(?:HTTP\s+)?(bearer|basic|x-api-key|x-access-token|oauth\s*2(?:\.0)?|noauth)\b/i)
    if (auth) current.auth = { type: auth[1].toLowerCase().replace(/^oauth.*/, 'oauth2') }
    if (/\bclient_credentials\b/i.test(line)) current.auth.grant = 'client_credentials'
    const token = line.match(/^(?:token\s*url|令牌路径)\s*[:：]\s*(\S+)/i)
    if (token) current.auth.tokenUrl = token[1]
    const scope = line.match(/^scope\s*[:：]\s*(.+)/i)
    if (scope) current.auth.scope = scope[1]
  }
  if (current.url) yield current
}

function operation(request, schemes, warnings) {
  const { url, headers, body, response } = request
  const method = string(request.method).toUpperCase()
  if (!methods.includes(method)) {
    warnings.add('已跳过不支持的 HTTP 方法。')
    return
  }
  const params = new Map()
  function add(location, name, type = 'string', mandatory = false) {
    if (!name || !safePart(name) || (location === 'header' && !safeHeader(name))) {
      warnings.add('已忽略系统管理、敏感或不支持的参数，请核对映射。')
      return
    }
    params.set(location + ':' + name, { in: location, name, required: mandatory || Boolean(identity(name)),
      schema: { type: types.includes(type) ? type : 'string' } })
    if (params.size > 64) throw Error('单个步骤最多支持 64 个参数。')
  }
  const [raw, query = ''] = url.replace(origin, '').split('?')
  if (!raw.startsWith('/') || raw.length > 2048 || /[#\\\s]/.test(url))
    throw Error('请使用不含片段的接口路径，例如 GET /tickets/{id}。')
  const path = '/' + raw.slice(1).split('/').map(part => {
    const variable = part.match(/^:(\w[\w-]*)$|^\{([\w-]+)\}$|^\{\{([\w-]+)\}\}$/)
    if (variable) {
      const key = variable[1] || variable[2] || variable[3]
      if (!safePart(key) || params.has('path:' + key)) throw Error('路径变量名称不受支持或重复。')
      add('path', key, 'string', true)
      return '{' + key + '}'
    }
    if (!safePart(part) || !/^(?:[A-Za-z][A-Za-z_-]{0,47}|v\d{1,3})$/i.test(part))
      throw Error('请将路径中的实际编号、密钥或动态内容替换为 {id} 等命名变量。')
    if (method === 'GET' && /^(?:delete|remove|update|create|approve|cancel|submit|execute|revoke|reset)$/i.test(part))
      throw Error('检测到可能写入数据的 GET 请求，请改用明确的写操作。')
    return part
  }).join('/')
  const entries = request.query ?? (query ? query.split('&').map(pair => ({ key: pair.split('=')[0] })) : [])
  for (const row of [...entries, ...(request.queryFields ?? [])])
    add('query', string(row.key), row.type, required(string(row.description?.content ?? row.description)))
  for (const row of headers) {
    if (!/^(?:authorization|x-api-key|x-access-token|content-type|accept)$/i.test(row.key))
      add('header', string(row.key), 'string', required(string(row.description)))
  }
  const op = { parameters: [...params.values()], security: security(schemes, request, warnings), responses: {} }
  // A text attachment with no authentication declaration can supplement an
  // authenticated GET. An explicit "noauth" or unsupported declaration cannot.
  if (request.responseFields && !op.security.length && !authDeclared(request)) delete op.security
  const json = sample => ({ content: { 'application/json': { schema: sampleSchema(parse(sample)) } } })
  if (body?.trim()) {
    if (method === 'GET') throw Error('GET 不支持请求体，请将参数放在查询区。')
    op.requestBody = json(body)
  }
  if (response?.trim() || request.responseFields?.length) {
    let schema
    if (response?.trim()) {
      schema = sampleSchema(parse(response))
      if (request.responseFields?.length) schema = completeSample(schema, request.responseFields, warnings)
    } else schema = tableSchema(request.responseFields, warnings)
    op.responses['200'] = { description: '成功', content: { 'application/json': { schema } } }
  } else warnings.add('缺少成功响应样例，请补充含归属字段和业务字段的 JSON。')
  return { method: method.toLowerCase(), path, op }
}

export function normalizeDocument(text) {
  if (typeof text !== 'string' || !text.trim()) throw Error('请上传或粘贴接口文档。')
  if (text.length > 1024 * 1024) throw Error('请将文档精简到 1 MB 以内。')
  const source = /^[\[{]/.test(text.trim()) ? parse(text.trim()) : null
  if (source?.openapi) return { doc: source, format: 'OpenAPI', warnings: [] }
  if (source && (!Array.isArray(source.item) || !source.info || (source.info.schema && !/\/v2\.1\.0\//.test(source.info.schema))))
    throw Error('请使用 OpenAPI 3 或 Postman Collection v2.1 的 JSON 文档。')
  const warnings = new Set()
  const paths = {}
  const securitySchemes = {}
  // Preserve service boundaries without carrying hostnames or Postman variables into a plan.
  const services = new Map()
  const operations = source ? postman(source, undefined, warnings) : markdown(text)
  let count = 0
  for (const request of operations) {
    const result = operation(request, securitySchemes, warnings)
    if (!result) continue
    const { method, path, op } = result
    const host = request.url.match(origin)?.[0] ?? ''
    // Retain a canonical HTTPS origin as a local hint only. Host permissions and
    // credentials come from Studio, never from the imported document.
    if (/^https?:\/\//i.test(host) && /[@%\p{C}]/u.test(host))
      throw Error('请先移除地址中的凭据和特殊字符，再导入。')
    const absolute = /^https:\/\//i.test(host) && !/[{}]/.test(host)
    const endpoint = absolute ? URL.parse(host) : null
    if (absolute && !endpoint) throw Error('请核对接口的 HTTPS 地址。')
    const key = endpoint?.origin ?? host
    if (!services.has(key)) services.set(key, services.size + 1)
    op.servers = [{ url: endpoint?.origin ?? '/service-' + services.get(key) }]
    const item = paths[path] ??= {}
    if (item[method]) throw Error('同一个方法和路径存在多个定义，请保留一份再导入。')
    if (++count > 500) throw Error('请将文档精简到 500 个操作以内。')
    item[method] = op
  }
  if (!count) {
    if (!source && /^(?:请求方式|请求方法|method|(?:GET|POST|PUT|DELETE|PATCH)\s*$)/im.test(text))
      throw Error('未找到可配对的接口路径。请在方法旁补充路径，例如 GET /tickets/{id}。')
    if (!source && /^(?:请求地址|接口地址|请求路径|接口路径|endpoint|URL|https?:\/\/|\/\w)/im.test(text))
      throw Error('接口地址缺少明确的 HTTP 方法。请核对原文并在路径前补充方法，例如 GET /tickets/{id}。')
    throw Error('未识别到接口。请按 GET /tickets/{id} 这样的格式逐行写出方法和路径，再附 JSON 响应示例。')
  }
  if (services.size > 1) warnings.add('文档包含多个服务或地址变量，请分别核对服务地址、凭据和跨系统字段映射。')
  const doc = { openapi: '3.0.3', paths, components: { securitySchemes } }
  return { doc, format: source ? 'Postman' : 'Markdown / 文本', warnings: [...warnings] }
}
