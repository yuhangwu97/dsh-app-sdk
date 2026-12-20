import { normalizeDocument } from './http-document.js'
import { analyzeDocument, receiptOperation } from './http-planner.js'
import { httpOperations, reader } from './http-import.js'

const limit = 1024 * 1024
export const maxSources = 6
export const textSize = text => new TextEncoder().encode(text).length
const plain = obj => obj && typeof obj === 'object' && !Array.isArray(obj)

export async function readUpload(file, designConnector) {
  const binary = /\.(docx|pdf)$/i.test(file.name)
  if (/\.doc$/i.test(file.name)) throw Error('请先将旧版 Word 另存为 .docx。')
  if (file.size > (binary ? 10 : 1) * limit) throw Error('文件超过 ' + (binary ? 10 : 1) + ' MiB，请精简。')
  if (!binary) return { text: await file.text() }
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reader.onabort = () => reject(Error('无法读取文件，请重新上传。'))
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.readAsDataURL(file)
  })
  return designConnector({ method: 'httpDocument', filename: file.name, data })
}

export function documentError(error) {
  return ({
    __proto__: null,
    INVALID_INPUT: '无法提取正文，请检查格式、扫描件、加密、跳转或访问权限。',
    DENIED: '请检查文档来源许可、管理员身份和租户状态。',
    ABORTED: '读取超时，请缩小文档范围。',
    TENANT_BUSY: '正在处理其他文档，请稍后重试。',
    QUOTA_EXCEEDED: '正文或文件超过上限，请精简。',
    NOT_CONFIGURED: '未安装解析组件，请粘贴文字。',
  })[error.message] || error.message || '未能识别文档，请检查接口定义和 JSON 样例。'
}

async function parse(item) {
  if (item.ai) return structuredClone(item.ai)
  let text = item.text
  if (textSize(text) > limit) throw Error('每份正文最多 1 MiB，请精简。')
  const yaml = !/^\s*[{[]/.test(text) && /^["']?openapi["']?\s*:/im.test(text)
  if (yaml) {
    const parser = await import('./http-yaml.js').catch(() => { throw Error('无法加载 YAML 解析器，请改用 OpenAPI JSON。') })
    text = parser.openApiYaml(text)
  }
  const result = normalizeDocument(text)
  if (yaml) result.format += ' YAML'
  return result
}

function service(servers) {
  if (!Array.isArray(servers) || servers.length !== 1) return
  const url = servers[0]?.url
  if (typeof url !== 'string' || !/^https:\/\/[^\s@?#\\{}]+$/.test(url)) return
  const parsed = URL.parse(url)
  if (parsed && (parsed.href === url || parsed.origin === url)) return parsed.href.replace(/\/$/, '')
}

// Only combine repeated, explicitly addressed reads. Ambiguous response shapes
// or conflicting parameter contracts need review, never a last-writer winner.
function supplement(doc, primary, other) {
  const resolve = reader(doc)
  const conflict = key => { throw Error(key + ' 存在冲突，请核对原文并保留一致定义。') }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  if (primary.requestBody || other.requestBody) conflict('请求体')
  if (primary.security && other.security && !same(primary.security, other.security)) conflict('认证方式')
  primary.security ??= other.security
  const wrapper = obj => ['data', 'payload', 'result', 'records', 'items', 'rows', 'list', 'results', 'content', 'page'].find(key => {
    if (!Object.hasOwn(obj, key)) return false
    const child = resolve(obj[key])
    return !child.writeOnly && (child.type === 'array' || plain(child.properties) || !Object.keys(child).length || child.type === 'null')
  })
  function merge(a, b, depth = 0) {
    if (depth > 8) conflict('响应层级')
    const x = resolve(a), y = resolve(b)
    if (same(x, y)) return a
    if (!!x.writeOnly !== !!y.writeOnly) conflict('字段可见性')
    // The local sample reader represents an empty example array as {}.
    if (x.type === 'null' || (!Object.keys(x).length && y.type === 'array')) return b
    if (y.type === 'null' || (!Object.keys(y).length && x.type === 'array')) return a
    if (!same(x.type, y.type)) conflict('响应字段类型')
    if (x.type === 'array') return { ...x, items: merge(x.items, y.items, depth + 1) }
    if (plain(x.properties) && plain(y.properties)) {
      if (wrapper(x.properties) !== wrapper(y.properties)) conflict('响应包裹层级')
      const properties = { ...x.properties }
      for (const [key, child] of Object.entries(y.properties))
        properties[key] = Object.hasOwn(properties, key) ? merge(properties[key], child, depth + 1) : child
      return { ...x, properties }
    }
    if (!x.type || x.type === 'object') conflict('响应结构')
    return a
  }
  const params = new Map()
  for (const row of [...primary.parameters, ...other.parameters]) {
    const p = resolve(row)
    const key = p.in + '.' + p.name
    const known = params.get(key)
    if (known && (!!known.required !== !!p.required || !same(resolve(known.schema).type, resolve(p.schema).type))) conflict(key)
    params.set(key, p)
  }
  primary.parameters = [...params.values()]
  const success = op => ['200', '201', '202'].find(s => op.responses?.[s])
  const a = success(primary), b = success(other)
  const first = a && resolve(primary.responses[a]), second = b && resolve(other.responses[b])
  const left = first?.content?.['application/json']?.schema
  const right = second?.content?.['application/json']?.schema
  if (a && b && a !== b) conflict('成功响应状态码')
  if (right && !left) {
    if (first?.links) conflict('成功响应 Link')
    primary.responses = other.responses
  } else if (second?.links && !right) conflict('成功响应 Link')
  else if (left && right) {
    if (!same(first.links, second.links)) conflict('成功响应或 Link')
    primary.responses[a] = { ...first, content: { 'application/json': { schema: merge(left, right) } } }
  }
}

// Namespace every component reference before joining operations from different
// documents. An unresolved reference must never pick up a sibling's schema.
function scoped({ source: doc, index, entries, item }, warnings) {
  const prefix = 'doc' + index + '_'
  const singleService = entries.every(record => record.url === entries[0].url)
  const pointers = new Set(entries.map(({ path, method }) =>
    '#/paths/' + path.replaceAll('~', '~0').replaceAll('/', '~1') + '/' + method))
  const clone = JSON.parse(JSON.stringify(doc, (key, value) => {
    if (key === '$ref' && typeof value === 'string') return value.replace(/^#\/components\//, '#/components/' + prefix)
    if (key === 'operationId' && typeof value === 'string' && value) return prefix + value
    if (key === 'operationRef' && typeof value === 'string') {
      try { if (singleService && pointers.has(decodeURIComponent(value))) return value } catch { /* ignored below */ }
      warnings.push(item.name + ' · 已忽略不能在原文档内解析的 operationRef。')
      return undefined
    }
    return value
  }))
  clone.components = Object.fromEntries(Object.entries(clone.components ?? {}).map(([key, group]) => [prefix + key, group]))
  return clone
}

function join(group, warnings) {
  const doc = { openapi: '3.0.3', components: { securitySchemes: {} }, paths: Object.create(null) }
  const keys = new Map()
  const origin = new Map()
  const declarations = new Map()
  for (const { item, source, isolated, index, path, method, url } of group) {
    if (!keys.has(item)) {
      Object.assign(doc.components, isolated.components)
      keys.set(item, reader({ components: { securitySchemes: source.components?.securitySchemes } }))
    }
    const part = isolated.paths[path]
    const op = part[method]
    const id = method + ' ' + path
    const previous = origin.get(id) ?? []
    try {
      // Preserve operation overrides. Never infer missing or unsupported auth
      // from a similarly named scheme in another file.
      const rules = Object.hasOwn(op, 'security') ? op.security : isolated.security
      if (Array.isArray(rules)) {
        op.security = rules.map(rule => {
          if (!plain(rule)) throw Error('请核对认证声明。')
          const entries = Object.entries(rule)
          if (entries.length > 1) throw Error('请单独核对要求多种凭据的接口。')
          return Object.fromEntries(entries.map(([name, scopes]) => {
            const schemes = source.components?.securitySchemes
            if (!schemes || !Object.hasOwn(schemes, name)) return ['unknown' + index + '_' + name, scopes]
            const resolved = keys.get(item)(schemes[name])
            const key = JSON.stringify(resolved)
            if (!declarations.has(key)) {
              const alias = 'scheme' + declarations.size
              doc.components.securitySchemes[alias] = resolved
              declarations.set(key, alias)
            }
            return [declarations.get(key), scopes]
          }))
        })
      } else if (rules !== undefined) throw Error('请核对认证声明。')
      const params = new Map()
      const resolve = reader(doc)
      for (const raw of [...(part.parameters ?? []), ...(op.parameters ?? [])]) {
        const p = resolve(raw)
        params.set(p.in + '.' + p.name, raw)
      }
      op.parameters = [...params.values()]
      op.servers = [{ url }]
      const pathItem = doc.paths[path] ??= {}
      if (previous.length) {
        if (method !== 'get') throw Error('请将重复写操作拆开处理。')
        supplement(doc, pathItem[method], op)
        if (op.operationId && pathItem[method].operationId) {
          delete pathItem[method].operationId
          warnings.push(item.name + ' · 合并的 GET ' + path + ' 有多份 operationId，已停用该名称的 Link。')
        }
        warnings.push(item.name + ' · 已合并同一系统的 GET ' + path + '，请核对补充内容。')
      } else pathItem[method] = op
      origin.set(id, [...previous, item])
    } catch (error) {
      const reason = [...previous, item].map(d => d.name).join(' / ') + ' · ' + id + ' · ' + error.message
      for (const d of [...previous, item]) d.error = reason
      throw Error(reason)
    }
  }
  return { doc, origin }
}

export async function compileDocuments(items) {
  if (!items.length || items.length > maxSources) throw Error('请提供 1 至 ' + maxSources + ' 份文档。')
  const entries = [], warnings = [], byHost = new Map()
  const operations = [], provenance = new Map()
  let total = 0
  for (const [index, item] of items.entries()) {
    item.reads = []
    item.error = item.readError
    if (item.error) continue
    try {
      const { doc, format, warnings: notes } = await parse(item)
      item.format = [item.kind, format].filter(Boolean).join(' · ')
      item.count = undefined
      const imported = httpOperations(JSON.stringify(doc))
      total += imported.length
      if (total > 500) throw Error('合计最多 500 个接口，请缩小文档范围。')
      const source = { item, source: doc, index, entries: [] }
      for (const entry of imported) {
        const method = entry.method.toLowerCase()
        const path = doc.paths[entry.path]
        const op = path[method]
        const servers = op.servers ?? path.servers ?? doc.servers
        let url = service(servers)
        if (!url && item.base && (!servers?.length || (servers.length === 1 && /^\/service-\d+$/.test(servers[0]?.url)))) {
          url = item.base
          op.servers = [{ url }]
        }
        if (url) {
          if (!byHost.has(url)) byHost.set(url, new Set())
          byHost.get(url).add(item)
        }
        if (method === 'get' && url && URL.parse(url)?.origin === url &&
            /^\/[\w/{}.-]+$/.test(entry.path)) item.reads.push(url + entry.path)
        source.entries.push({ method, path: entry.path, url })
      }
      entries.push(source)
      warnings.push(...[...(item.warnings ?? []), ...notes].map(note => item.name + ' · ' + note))
    } catch (error) { item.error = documentError(error) }
  }
  if (items.some(d => d.error)) throw Error('有文档需要修正，请编辑对应的正文或移除该项。')
  for (const item of items) item.count = 0
  const groups = new Map()
  for (const source of entries) {
    for (const record of source.entries) {
      const shared = byHost.get(record.url)?.size > 1
      const key = shared ? record.url : source.item
      if (!groups.has(key)) groups.set(key, [])
      if (shared) source.isolated ??= scoped(source, warnings)
      groups.get(key).push({ ...source, ...record })
    }
  }
  for (const [key, group] of groups) {
    const first = group[0]
    try {
      const shared = typeof key === 'string'
      const { doc, origin } = shared ? join(group, warnings) : { doc: first.source }
      const catalog = analyzeDocument(doc)
      const accepted = shared ? null : new Set(group.map(x => x.method + ' ' + x.path))
      for (const op of catalog.operations) {
        const id = op.step.method.toLowerCase() + ' ' + op.step.path
        if (accepted && !accepted.has(id)) continue
        if (shared) op.name = op.name.replace(/^doc\d+_/, '')
        const sources = shared ? origin.get(id) : [first.item]
        for (const item of sources) item.count++
        const receipt = receiptOperation(op)
        if (receipt) provenance.set(receipt, { doc, sources: shared ? origin.get('get ' + receipt.step.path) : sources })
        provenance.set(op, { doc, sources })
        operations.push(op)
      }
      const label = [...new Set(group.map(row => row.item.name))].join('、')
      warnings.push(...catalog.warnings.map(note => label + ' · ' + note))
    } catch (error) {
      if (!group.some(row => row.item.error)) first.item.error = documentError(error)
      throw error
    }
  }
  if (!operations.length) throw Error('没有可使用的接口，请补充请求方式和地址。')
  const format = items.length > 1 ? items.length + ' 份文档' : items[0].format
  return { format, operations, warnings, provenance }
}
