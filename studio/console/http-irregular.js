import { safePart } from './http-import.js'

// Word tables arrive as pipe-delimited Markdown. PDF text may instead put the
// label, value and the rest of a long URL on separate lines.
const verb = /^(GET|POST|PUT|DELETE|PATCH)(?=[\s|:：]|$)\s*[|:：]?\s*/i
const address = /^(?:请求地址|请求路径|接口地址|接口路径|(?:请求|接口)?\s*URL|URI|endpoint|(?:request\s+)?(?:URL|path))\s*[:：|]?\s*/i
const source = /^(?:https?:\/\/|\{\{[\w.-]+\}\}\/|\/(?!\/))/i
const methodLabel = /^(?:请求方式|请求方法|请求类型|接口方法|HTTP\s*(?:方法|方式)|(?:HTTP\s+|request\s+)?method)\s*[:：|]?\s*/i
const pair = /^(认证方式|认证|鉴权方式|鉴权|auth(?:entication)?|authorization|x-api-key|x-access-token|token\s*url|令牌路径|scope|响应示例|返回示例|请求示例|请求体|(?:request|response)\s*(?:body|example|json|fields?|parameters?))\s*(?:\||\s)\s*(.+)$/i

function clean(raw) {
  let line = raw.trim()
  if (line.startsWith('|') && line.endsWith('|')) line = line.slice(1, -1).trim().replaceAll('\\|', '|')
  if (/^["\[{}\]]/.test(line)) return line
  return line.replace(/^[#>*\s•●-]+/, '').replace(/\x60|\*\*/g, '').trim()
}

function continuation(url, next) {
  if (!/^[\w\-/:.{}?&=]+$/.test(next)) return false
  return /[/?&=\-]$|\{[\w-]*$/.test(url) || /^(?:\/(?!\/)|[?&])/.test(next)
}

function readAddress(lines, index, value) {
  let rest = value.replace(address, '')
  if (!rest && address.test(value) && index + 1 < lines.length) rest = lines[++index]
  if (!source.test(rest)) return
  const [first, ...parts] = rest.split(/[\s|]+/)
  let url = first
  for (const part of parts) {
    if (!continuation(url, part)) break
    url += part
  }
  for (let n = 0; n < 8 && url.length < 4096 && index + 1 < lines.length; n++) {
    if (!continuation(url, lines[index + 1])) break
    url += lines[++index]
  }
  return { url, index }
}

function heading(lines, index) {
  const start = lines[index].replace(/^(?:\d+[.)、]\s*)?(?:接口\s*[:：]\s*)?/, '')
  const prefix = start.replace(methodLabel, '') || lines[++index]
  if (!prefix) return
  const match = prefix.match(verb)
  if (match) {
    const value = prefix.slice(match[0].length) || lines[++index]
    const target = value && readAddress(lines, index, value)
    if (target) return { ...target, method: match[1] }
  } else if (address.test(start)) {
    const target = readAddress(lines, index, start)
    if (!target) return
    const value = lines[target.index + 1]
    if (!value) return
    let end = target.index + 1
    const suffix = value.replace(methodLabel, '') || lines[++end]
    const method = suffix?.match(verb)
    if (method && method[0] === suffix) return { url: target.url, index: end, method: method[1] }
  }
}

// Retain unrecognized text for manual review. Only combine neighboring method
// and address declarations. A bare URL never supplies a default HTTP method.
export function documentLines(text) {
  const lines = []
  let fence = ''
  for (const raw of text.split(/\r\n?|\n/)) {
    const marker = raw.trim().match(/^(?:\x60{3}|~~~)\s*(\w*)/)
    if (marker) {
      fence = fence ? '' : /^(?:json|http|text|plaintext)?$/i.test(marker[1]) ? 'data' : 'skip'
      continue
    }
    if (fence !== 'skip' && raw.trim()) lines.push(clean(raw))
  }
  const result = []
  for (let i = 0; i < lines.length; i++) {
    const row = heading(lines, i)
    if (row) {
      result.push(row.method.toUpperCase() + ' ' + row.url)
      i = row.index
    } else if (/^[A-Za-z_][\w.\[\]-]{0,127}$/.test(lines[i]) &&
      scalar.has(lines[i + 1]?.toLowerCase()) && !verb.test(lines[i]) && !fieldSection(lines[i], 'GET')) {
      // PDF table cells may be separated by line breaks. Join only an explicit
      // identifier, a known scalar and an optional standalone requirement.
      const name = lines[i]
      const type = lines[++i]
      const flag = /^(?:required|optional|必填|非必填|可选|是|否|yes|no)$/i.test(lines[i + 1]) ? lines[++i] : ''
      result.push([name, type, flag].join(' ').trim())
    } else result.push(lines[i].replace(pair, '$1：$2'))
  }
  return result
}

const scalar = new Map([
  ['string', 'string'], ['text', 'string'], ['字符串', 'string'], ['文本', 'string'],
  ['integer', 'integer'], ['int', 'integer'], ['int32', 'integer'], ['int64', 'integer'], ['long', 'integer'], ['整数', 'integer'], ['整型', 'integer'],
  ['number', 'number'], ['decimal', 'number'], ['float', 'number'], ['double', 'number'], ['数字', 'number'], ['数值', 'number'],
  ['boolean', 'boolean'], ['bool', 'boolean'], ['布尔', 'boolean'], ['布尔值', 'boolean'],
])

// Shared section boundaries keep a response column out of Query, and vice versa.
export function fieldSection(line, method) {
  const label = line.match(/^(响应|返回|出参|输出|response|output|请求体|请求参数|入参|输入|请求|request(?: body| parameters?| params?)?|body|query|查询参数|查询条件|headers?|请求头|路径参数|path)(?:\s*(?:参数|示例|样例|数据|字段|结果|说明|示例值|参数表|字段表|字段说明|参数说明|字段列表|参数列表|body|example|fields?|parameters?|params?|json)){0,2}\s*(?:[:：|]\s*|(?=\[|\{)|$)/i)
  if (!label) return
  const query = /^(query|查询参数|查询条件)/i.test(label[1]) || method?.toUpperCase() === 'GET' &&
    /^(请求参数|入参|输入|request (?:parameters?|params?))$/i.test(label[1])
  const section = /^(响应|返回|出参|输出|response|output)/i.test(label[1]) ? 'response' :
    /^(header|请求头)/i.test(label[1]) ? 'headers' : /^(path|路径参数)/i.test(label[1]) ? 'path' : query ? 'query' : 'body'
  return { section, sample: /示例|样例|example/i.test(label[0]), rest: line.slice(label[0].length) }
}

export function fieldRow(line) {
  if (line.length > 2048) return
  const cells = line.split(/[\s|()（）、,，:：;；]+/u).filter(Boolean)
  if (cells.length < 2) return
  const location = cells.slice(0, 2).findIndex(c => /^(query|header|path)$/i.test(c))
  const where = location < 0 ? '' : cells.splice(location, 1)[0].toLowerCase()
  // A description may precede a parenthesized API name, e.g. 客户编号（customerId）.
  if (/^[\p{Script=Han}]+[（(][a-z_]/iu.test(line)) cells.shift()
  const key = cells.shift()
  const values = cells.slice(0, 2)
  const type = values.map(c => scalar.get(c.toLowerCase())).find(Boolean)
  if (!type || !/^[a-z_][\w.\-\[\]]{0,127}$/i.test(key)) return
  const mandatory = values.some(c => /^(?:是|y|yes|true|1)$/i.test(c))
  return { key, type, where, description: mandatory ? 'required' : values.join(' ') }
}

// Split only complete declarations. Punctuation inside "id (string, required)"
// belongs to the same field. Never split an example value into extra fields.
export function declarations(line) {
  if (line.length > 2048 || /[|"={}]/.test(line)) return [line]
  const pieces = line.split(/[;；,，、]\s*(?=(?:[A-Za-z_][\w.\[\]-]*\s*(?:[（(:：]|\s)|[\p{Script=Han}]+[（(][a-z_]))/iu)
  return pieces.length > 1 && pieces.every(item => fieldRow(item)) ? pieces : [line]
}

// Reconstruct schema from explicit field names only. No values, comments or
// inferred wrapper names are copied from the table. A JSON sample takes priority.
export function tableSchema(fields, warnings) {
  const root = { type: 'object', properties: Object.create(null) }
  for (const { key, type } of fields) {
    const names = key.split('.')
    if (names.length > 8 || !names.every(name => safePart(name.replace(/\[\]$/, ''))) || key.endsWith('[]')) {
      warnings.add('已跳过含敏感字段、数组值或不支持的响应字段，请核对映射。')
      continue
    }
    let row = root
    for (const [i, name] of names.entries()) {
      const list = name.endsWith('[]')
      const part = list ? name.slice(0, -2) : name
      const object = { type: 'object', properties: Object.create(null) }
      const schema = i === names.length - 1 ? { type } : list ? { type: 'array', items: object } : object
      const child = row.properties[part] ??= schema
      if (schema.type !== child.type) throw Error('响应表包含类型冲突，请核对同名字段或改用响应 JSON。')
      row = list ? child.items : child
    }
  }
  warnings.add('根据字段表还原响应结构，请确认响应根路径、列表层级和记录归属。')
  return root
}

// A sample can contain empty arrays or null leaves. Only replace a hole when
// an explicit, matching field path documents its shape. Never guess a wrapper.
export function completeSample(schema, fields, warnings) {
  const described = tableSchema(fields, warnings)
  function visit(sample, table) {
    if (sample.type === 'null' || (!sample.type && table.type === 'array')) {
      warnings.add('已按字段表补充示例中的空数组或空值，请确认字段类型和层级。')
      return table
    }
    if (sample.type === 'array' && table.type === 'array') sample.items = visit(sample.items, table.items)
    if (sample.type === 'object' && table.type === 'object') {
      for (const [key, child] of Object.entries(table.properties)) {
        if (Object.hasOwn(sample.properties, key)) sample.properties[key] = visit(sample.properties[key], child)
      }
    }
    return sample
  }
  return visit(schema, described)
}
