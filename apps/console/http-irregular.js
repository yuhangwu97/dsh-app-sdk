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
  return line.replace(/^[#>*\s-]+/, '').replace(/\x60|\*\*/g, '').trim()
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
    } else result.push(lines[i].replace(pair, '$1：$2'))
  }
  return result
}

const scalar = new Map([
  ['string', 'string'], ['text', 'string'], ['字符串', 'string'], ['文本', 'string'],
  ['integer', 'integer'], ['int', 'integer'], ['long', 'integer'], ['整数', 'integer'], ['整型', 'integer'],
  ['number', 'number'], ['float', 'number'], ['double', 'number'], ['数字', 'number'], ['数值', 'number'],
  ['boolean', 'boolean'], ['bool', 'boolean'], ['布尔', 'boolean'], ['布尔值', 'boolean'],
])

export function fieldRow(line) {
  if (line.length > 2048) return
  const cells = line.split(/[\s|()（）、,，:：]+/u).filter(Boolean)
  if (cells.length < 2) return
  const location = cells.slice(0, 2).findIndex(c => /^(query|header|path)$/i.test(c))
  const where = location < 0 ? '' : cells.splice(location, 1)[0].toLowerCase()
  const key = cells.shift()
  const values = cells.slice(0, 2)
  const type = values.map(c => scalar.get(c.toLowerCase())).find(Boolean)
  if (!type || !/^[a-z_][\w.\-\[\]]{0,127}$/i.test(key)) return
  const mandatory = values.some(c => /^(?:是|y|yes|true|1)$/i.test(c))
  return { key, type, where, description: mandatory ? 'required' : values.join(' ') }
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
