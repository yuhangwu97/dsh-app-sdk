import { documentLines } from './http-irregular.js'
import { normalizeDocument } from './http-document.js'
import { safePart } from './http-import.js'
import { analyzeDocument, safeLabel } from './http-planner.js'

const clues = {
  query: /query|查询参数|入参|请求参数|传入/i, response: /response|返回|出参|响应|结果字段/i,
  required: /\brequired\b|必填|必须/i, optional: /optional|可选|非必填/i,
  list: /列表|数组|逐条|\[\]|\barray\b/i, string: /文本|字符|\b(string|text)\b/i,
  integer: /整数|整型|\b(int|integer|long)\b/i, number: /数值|数字|\b(number|double|float)\b/i,
  boolean: /布尔|\bbool(ean)?\b/i, tenant: /租户|企业|组织/, employee: /用户|员工|成员/,
  customer: /客户/, ticket: /工单/, identifier: /编号|标识|单号/, status: /状态/, amount: /金额/,
  title: /标题/, date: /日期|时间/,
}
const wrapper = /^(?:data|items|records|payload|result|rows|list|results|content|page)$/
const clean = name => safePart(name) && safeLabel(name) && !/^(?:true|false|null|runId|idempotencyKey)$/i.test(name)

// Send only field names and a fixed vocabulary. Keep hosts and local auth evidence out of the model.
export function documentEvidence(text) {
  if (!text.trim() || /^\s*[\[{]/.test(text) || /^\s*openapi\s*:/im.test(text))
    throw Error('仅用于文字描述的查询接口，请粘贴带有 GET 路径和字段说明的片段。')
  const blocks = [], systems = new Map()
  const defaults = []
  let block, section
  for (const line of documentLines(text)) {
    const route = line.match(/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+(\S+)/i)
    if (route) {
      block = undefined
      section = ''
      if (route[1].toUpperCase() !== 'GET') continue
      const split = route[2].match(/^(https:\/\/[^/?#@\\]+)?(\/[^?#\\]+)(?:\?([^#]*))?$/i)
      if (!split) throw Error('请只保留 HTTPS 或相对路径，并移除凭据和片段。')
      const [, origin = '', path, query = ''] = split
      if (!path.slice(1).split('/').every(part => clean(part.replace(/^\{([\w-]+)\}$/, '$1'))))
        throw Error('请将真实编号和敏感标识改为路径变量。')
      if (!systems.has(origin)) systems.set(origin, systems.size + 1)
      block = { origin, path, system: systems.get(origin), fields: new Map(), auth: [...defaults] }
      blocks.push(block)
      for (const pair of query.split('&')) add(pair.split('=')[0], ['query'])
      if (blocks.length > 16) throw Error('每次最多识别 16 个查询，请精简文档。')
      continue
    }
    if (/^(认证方式|鉴权方式|鉴权|认证|auth(?:entication)?|authorization|x-api-key|x-access-token|token\s*url|令牌路径|scope)\s*[:：]/i.test(line)) {
      if (block) block.auth.push(line)
      else if (!blocks.length) defaults.push(line)
      continue
    }
    if (!block || /密码|密钥|凭据|令牌|bearer\s|cookie|authorization|password|secret|token|api[-_]?key|signature/i.test(line)) continue
    const labels = Object.keys(clues).filter(key => clues[key].test(line))
    if (labels.includes('optional') && labels.includes('required')) labels.splice(labels.indexOf('required'), 1)
    if (labels.includes('response')) section = 'response'
    else if (labels.includes('query')) section = 'query'
    if (section && !labels.includes(section)) labels.push(section)
    // Read JSON keys but never JSON values, sample literals or raw prose.
    if (/["{}]/.test(line)) {
      for (const [, key, array] of line.matchAll(/"([A-Za-z_][\w-]*)"\s*:\s*(\[)?/g))
        add(key, ['response', ...(array ? ['list'] : [])])
      continue
    }
    if (!labels.length) continue
    const declaration = line.split(/(?:示例|样例|例如|默认|example|default|=)/i)[0]
    const key = declaration.match(/^(?:字段名?|参数名?|输出|输入|入参|出参|返回字段|查询参数|Query|Response)?[\s|:：]*([A-Za-z_][\w-]*(?:\[\])?(?:\.[A-Za-z_][\w-]*(?:\[\])?)*)/i)?.[1]
      ?? declaration.match(/[\p{Script=Han}]【?[(（\s:：]+([a-zA-Z_][\w-]*)[）)\s，,。】]*$/u)?.[1]
    if (!key || /^(?:string|int|integer|number|boolean|bool|json|text|request|response|query|headers?|body|path|field|name\s+type|parameters?)$/i.test(key)) continue
    for (const name of key.replaceAll('[]', '').split('.')) add(name, labels)
  }
  function add(name, labels) {
    if (!clean(name)) return
    if (!block.fields.has(name)) block.fields.set(name, new Set())
    const set = block.fields.get(name)
    for (const label of labels) set.add(label)
    if (block.fields.size > 64) throw Error('单个接口最多 64 个字段，请缩小范围。')
  }
  if (!blocks.length || blocks.some(b => !b.fields.size))
    throw Error('没有找到足够的字段线索，请保留明确的 GET 路径和字段名，例如 customerId（客户编号，必填）。')
  const fragments = blocks.map(({ system, path, fields }) => ({
    system, method: 'GET', path, fields: [...fields].map(([name, hints]) => ({ name, hints: [...hints] })),
  }))
  if (new TextEncoder().encode(JSON.stringify(fragments)).length > 48 * 1024) throw Error('识别范围超过 48 KiB，请精简文档。')
  function build(proposal) {
    const { doc, warnings } = normalizeDocument(blocks.map(b =>
      ['GET ' + b.origin + b.path, ...b.auth].join('\n')).join('\n'))
    if (proposal?.operations?.length !== fragments.length) throw Error('INVALID_OUTPUT')
    for (const [i, { inputs, outputs, wrappers, list }] of proposal.operations.entries()) {
      const { path, fields } = fragments[i]
      const op = doc.paths[path].get
      for (const { field, type, required } of inputs)
        op.parameters.push({ in: 'query', name: fields[field].name, required, schema: { type } })
      const properties = Object.fromEntries(outputs.map(({ field, type }) => [fields[field].name, { type }]))
      let schema = { type: 'object', properties }
      if (list) schema = { type: 'array', items: schema }
      for (const index of wrappers.toReversed()) {
        const name = fields[index].name
        if (!wrapper.test(name)) throw Error('INVALID_OUTPUT')
        schema = { type: 'object', properties: { [name]: schema } }
      }
      op.responses['200'] = { description: '候选结构', content: { 'application/json': { schema } } }
    }
    const result = analyzeDocument(doc)
    return { doc, format: 'AI 识别 · 只读接口', operations: result.operations,
      warnings: ['请逐项核对 AI 识别的字段方向、类型、必填项和列表层级。写操作未参与识别。',
        ...warnings.filter(w => !w.startsWith('缺少成功响应样例')), ...result.warnings] }
  }
  return { fragments, build }
}
