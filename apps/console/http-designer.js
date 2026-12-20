import { afterEditor, validateAfter } from './http-after.js'
import { bindOutput, httpCanvas, outputOptions, parents, sourceIndex, streamInputs, upstreamFields } from './http-canvas.js'
import { httpOperations, identity, methods, safeHeader, safePart, sampleFields, suggest, types } from './http-import.js'

const sections = { path: 'Path', query: 'Query', header: 'Header', body: 'Body' }
const hints = {
  path: '在路径中填写 {参数名}，自动生成参数行。每个占位符占一个完整路径段。',
  query: '每行一个查询条件。多个位置可以复用同名、同类型的员工输入。选填项留空时不发送。',
  header: '支持 X-Business-*、X-App-*、X-Region、X-Channel、X-Locale、X-Client-Version、X-API-Version、Accept-Language 和 If-Match。请在认证区配置凭据。',
  body: '逐行构建 JSON 对象。嵌套键用点分隔，例如 customer.name。仅写操作可发送请求体。',
}
const sourceNames = {
  input: '员工填写', tenant: '当前企业', user: '当前员工', constant: '固定值',
  previous: '前置结果', idempotencyKey: '幂等键', runId: '运行编号',
}
const transforms = { keep: '保留原值', string: '转文本', number: '转数字', boolean: '转布尔', trim: '去首尾空格', upper: '转大写', lower: '转小写' }
const ownerLabels = { tenant: '企业归属字段', user: '员工归属字段', id: '业务单号字段' }
const operators = { eq: '等于', ne: '不等于', contains: '包含', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于' }
const numeric = op => ['gt', 'gte', 'lt', 'lte'].includes(op)
const decimal = value => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && Math.abs(Number(value)) <= Number.MAX_SAFE_INTEGER
const usableText = value => value?.trim() && value.length <= 4096 && !/[\p{Cc}\p{Surrogate}]/u.test(value)
const maxSteps = 6
const namePattern = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const refPattern = /^\{([A-Za-z_][A-Za-z0-9_-]{0,62})\}$/
const references = path => path.split('/').map(segment => refPattern.exec(segment)?.[1]).filter(Boolean)
const validField = (key, max = 5) => key.length <= (max === 8 ? 256 : 128) &&
  key.split('.').length <= max && key.split('.').every(safePart)
const validPath = path => path.length <= 2048 && path.startsWith('/') && path.split('/').slice(1)
  .every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(part) || refPattern.test(part))
const blank = () => ({ method: 'GET', path: '', params: [], responsePath: '', list: false,
  owner: { tenant: '', user: '', id: '' }, outputs: [] })

function element(tag, className, ...items) {
  const result = document.createElement(tag)
  result.className = className
  result.append(...items.filter(item => item != null))
  return result
}
const box = (cls, ...items) => element('div', cls, ...items)
const label = (name, field) => element('label', '', element('span', '', name), field)
const note = text => element('small', 'hd-note', text)
function button(text, onclick, cls = 'compact') {
  return Object.assign(element('button', cls, text), { type: 'button', onclick })
}
function input(name, value, placeholder, change, maxLength = 128) {
  const field = Object.assign(document.createElement('input'), { value, placeholder, maxLength, autocomplete: 'off', spellcheck: false })
  field.setAttribute('aria-label', name)
  field.oninput = () => change(field.value)
  return field
}
function select(name, value, options, change) {
  const field = document.createElement('select')
  field.setAttribute('aria-label', name)
  for (const [key, caption] of Object.entries(options)) field.add(new Option(caption, key))
  field.value = value
  field.onchange = () => change(field.value)
  return field
}
function check(text, checked, change) {
  const field = Object.assign(document.createElement('input'), { type: 'checkbox', checked })
  field.onchange = () => change(field.checked)
  return element('label', 'hd-check', field, text)
}
const choices = list => Object.fromEntries(list.map(value => [value, value]))
const entry = (name, field) => box('hd-cell', element('span', 'hd-key', name), field)
function remove(name, onclick) {
  const action = button('移除', onclick, 'hd-remove')
  action.setAttribute('aria-label', '移除' + name)
  return action
}

function importer(apply, onDocument) {
  const panel = element('details', 'hd-import')
  const text = Object.assign(document.createElement('textarea'), {
    rows: 3, placeholder: '粘贴已脱敏的 OpenAPI 3.0 / 3.1 JSON', spellcheck: false, maxLength: 1024 * 1024,
  })
  text.setAttribute('aria-label', 'OpenAPI JSON 文档')
  const file = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' })
  file.setAttribute('aria-label', '选择 OpenAPI JSON 文件')
  const info = note('')
  info.setAttribute('role', 'status')
  const operations = document.createElement('select')
  operations.setAttribute('aria-label', '选择 HTTP 操作')
  const matches = box('hd-row', operations)
  const search = input('搜索接口', '', '按方法、路径或操作 ID 搜索', filter)
  const results = box('hd-stack', search, matches)
  let source, canAppend = false
  let options = []
  let fileVersion = 0
  function status(message, error = false) {
    info.textContent = message
    info.classList.toggle('hd-error', error)
  }
  function selected() {
    const op = options[operations.value]
    append.disabled = !canAppend || op?.method !== 'GET'
    replace.disabled = !op
    if (op) onDocument?.(source, op.method, op.path)
    else onDocument?.(null)
  }
  operations.onchange = selected
  function filter() {
    operations.replaceChildren()
    const term = search.value.trim().toLowerCase()
    options.forEach(({ method, path, name }, i) => {
      const title = [method, path, name].join(' ').trim()
      if (title.toLowerCase().includes(term)) operations.add(new Option(title, String(i)))
    })
    if (!operations.length) operations.add(new Option('没有匹配的操作', ''))
    selected()
  }
  function clear() {
    ++fileVersion
    if (source) onDocument?.(null)
    source = undefined
    options = []
    operations.replaceChildren()
    results.hidden = true
    status('')
  }
  function parse() {
    clear()
    try {
      options = httpOperations(text.value, doc => { source = doc })
      search.value = ''
      filter()
      results.hidden = false
      status('找到 ' + options.length + ' 个操作。可以继续选择其他接口追加到流程，写操作须独立配置。')
    } catch (error) { status(error.message, true) }
  }
  const replace = button('', () => use(false))
  const append = button('追加 GET', () => use(true))
  matches.append(replace, append)
  function use(after) {
    const operation = options[operations.value]
    if (!operation) return status('请先选择操作。', true)
    try {
      apply(operation.read(), after)
      status('已导入 ' + operation.method + ' ' + operation.path + '。可继续添加其他操作。')
    } catch (error) { status(error.message, true) }
  }
  function reset() {
    text.value = file.value = ''
    clear()
  }
  text.oninput = () => { file.value = ''; clear() }
  file.onchange = async () => {
    clear()
    const version = fileVersion
    const current = file.files[0]
    if (!current) return
    text.value = ''
    if (current.size > 1024 * 1024) return status('请选择 1 MB 以内的 JSON 文件。', true)
    try {
      const value = await current.text()
      if (version !== fileVersion) return
      text.value = value
      parse()
    } catch { if (version === fileVersion) status('文件读取失败。', true) }
  }
  reset()
  panel.append(element('summary', '', '从 OpenAPI JSON 导入'),
    box('hd-stack', note('仅在浏览器读取文档，不导入凭据、示例或默认值。替换步骤会重设该步的参数和响应映射。'),
      text, box('hd-row', file, button('解析接口', parse), button('清空文档', reset)), results, info))
  function target(index, allowAppend) {
    replace.textContent = '替换第 ' + (index + 1) + ' 步'
    canAppend = allowAppend
    append.disabled = !canAppend || options[operations.value]?.method !== 'GET'
  }
  return { panel, target, reset }
}

function syncPath(step) {
  const params = step.params.filter(param => param.in !== 'path')
  const slots = [...new Set(references(step.path))]
  step.params = [...slots.map(name => step.params.find(param => param.in === 'path' && param.name === name) ??
    suggest('path', name)), ...params]
}

function validate(chain, receiptPath, systems, review, writeApps) {
  if (review !== undefined) {
    if (chain.some(step => step.method !== 'GET')) throw Error('人工审批节点仅适用于查询流程。写操作使用独立审批。')
    const title = review?.label
    if (typeof title !== 'string' || title.length > 60 || title.trim() !== title ||
        !/^[\p{Script=Han}A-Za-z0-9 _，、·（）()-]+$/u.test(title) || !/[\p{Script=Han}A-Za-z]/u.test(title) ||
        /密码|密钥|口令|凭证|令牌|凭据|秘钥|验证码|bearer|basic\s|\bsk[-_]|gh[pousr]_|[a-z\d_-]{32,}|\d{6}/i.test(title) ||
        /password|passwd|passphrase|secret|apikey|accesskey|privatekey|token|credential|authentication|authorization|cookie|sessionid|^auth$|pwd(?:id|hash|key|value)?$/i.test(title.replace(/[ _-]/g, '')))
      throw Error('请填写 1 至 60 字的审批标题。使用简短的中英文业务名称，移除编号、网址、敏感信息和首尾空格。')
  }
  const inputs = new Map()
  function verify(step, index) {
    const previous = chain[index - 1]
    const refs = references(step.path)
    if (!validPath(step.path) || new Set(refs).size !== refs.length) throw Error('请检查路径。每个占位符需独占一段且只出现一次。')
    const write = step.method !== 'GET'
    if (step.service && !Object.hasOwn(systems, step.service)) throw Error('请选择可用的业务系统。')
    if (step.retry !== undefined && (write || ![1, 2].includes(step.retry)))
      throw Error('仅 GET 可设异常重试，可选 1 次或 2 次。')
    if (write && step.service) throw Error('写操作须在主系统独立配置。')
    if (!index && chain.every(item => item.service)) throw Error('请至少保留一个使用主系统的查询步骤。')
    if (write && (chain.length > 1 || step.list)) throw Error('写操作仅支持独立请求和单条响应。')
    if (step.list && index < chain.length - 1 && chain.slice(0, index).some(s => s.list))
      throw Error('流程中只允许一个前置步骤返回列表。最后一步仍可返回列表。')
    if (step.when) {
      const { mode = 'all', extra = [], otherwise } = step.when
      if (!['all', 'any'].includes(mode) || !Array.isArray(extra) || extra.length > 3)
        throw Error('每步最多 4 个条件，支持全部满足或任一满足。')
      for (const [i, { field, op, value }] of [step.when, ...extra].entries()) {
        const prefix = '条件 ' + (i + 1) + ' · '
        if (!field || !previous?.outputs.some(output => output.alias === field))
          throw Error(prefix + '请选择有效的上一步输出。')
        if (!Object.hasOwn(operators, op) || !usableText(value)) throw Error(prefix + '请核对比较方式与比较值。')
        if (numeric(op) && !decimal(value)) throw Error(prefix + '大小比较请填写十进制数字。')
      }
      if (otherwise !== undefined && (!validPath(otherwise) ||
          references(otherwise).sort().join(',') !== refs.sort().join(',')))
        throw Error('备用路径必须使用与当前请求相同的路径参数，每个参数只出现一次。')
    }
    const named = new Set()
    const compact = name => name.replace(/[_.-]/g, '').toLowerCase()
    const reserved = name => ['runid', 'idempotencykey'].includes(compact(name.split('.').at(-1)))
    const ids = ['id', compact(step.owner.id), compact(step.owner.id.split('.').at(-1))]
    const referencesId = row => ids.includes(compact(row.name))
    const connected = step.when || step.params.some(p => p.from === 'previous')
    if (step.independent !== undefined && (step.independent !== true || !previous || connected))
      throw Error('仅无上游依赖的后续 GET 查询可设为独立起点。')
    if (previous && !connected && !step.independent)
      throw Error('请绑定上游结果、添加执行条件，或将无依赖的查询设为独立起点。')
    if (step.params.length > 64) throw Error('每个请求最多支持 64 个参数。')
    for (const row of step.params) {
      const key = row.in + ':' + row.name.toLowerCase()
      if (named.has(key)) throw Error('请移除重复参数 ' + row.name + '。')
      named.add(key)
      if (row.in === 'body' && !write) throw Error('请移除 GET 请求的 Body 参数。')
      if (row.in === 'body' ? !validField(row.name) : !safePart(row.name))
        throw Error('请检查 ' + sections[row.in] + ' 参数名，避免空值、保留字与敏感字段。')
      if (row.in === 'header' && !safeHeader(row.name)) throw Error('请核对 Header 参数名与允许的请求头。')
      const binding = row.in === 'header' ? row.name.replace(/^x-(?:business|app)-/i, '') : row.name
      const actor = identity(binding, step.owner)
      if (row.in === 'body' && step.params.some(param => param.in === 'body' &&
          param.name.toLowerCase().startsWith(row.name.toLowerCase() + '.')))
        throw Error('Body 键 ' + row.name + ' 不能同时作为值和嵌套对象。')
      if (referencesId(row) && ((write && !row.required) || !['string', 'integer'].includes(row.type) ||
          !['input', 'constant', 'previous'].includes(row.from)))
        throw Error(row.name + ' 是目标单号，请使用 string 或 integer，写操作设为必填。')
      if (reserved(binding) && compact(row.from) !== compact(binding.split('.').at(-1)))
        throw Error('幂等键和运行编号由服务端注入，请核对参数来源。')
      if (['tenant', 'user'].includes(row.from) && !['string', 'integer'].includes(row.type))
        throw Error('企业和员工标识只支持 string 或 integer。')
      if (actor && actor !== row.from) throw Error(row.name + ' 应绑定' + sourceNames[actor] + '。')
      if (row.from === 'input') {
        if (!row.value || !namePattern.test(row.value) || !safePart(row.value)) throw Error('请填写员工输入名，仅使用英文字母、数字和下划线。')
        if (identity(row.value, step.owner) || reserved(row.value)) throw Error('身份字段、幂等键和运行编号不能作为员工填写的变量。')
        if (inputs.has(row.value) && inputs.get(row.value) !== row.type) throw Error('同名员工输入必须使用相同类型。')
        if (!inputs.has(row.value) && [...inputs.keys()].some(key => key.toLowerCase() === row.value.toLowerCase()))
          throw Error('请统一同名员工输入的大小写。')
        inputs.set(row.value, row.type)
        if (inputs.size > 32) throw Error('员工输入合计不能超过 32 项。')
      }
      if (row.from === 'constant') {
        const { value, name, type } = row
        if (!usableText(value)) throw Error('请补充 ' + name + ' 的固定值。')
        if ((type === 'boolean' && !['true', 'false', '1', '0'].includes(value)) ||
            (type === 'number' && !decimal(value)) ||
            (type === 'integer' && (!decimal(value) || !Number.isSafeInteger(Number(value)) || String(Number(value)) !== value)))
          throw Error(name + ' 的固定值与所选类型不符。')
        if ((row.in === 'path' || referencesId(row)) && !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(value))
          throw Error(name + ' 的固定值不符合路径段或单号格式。')
        if (row.in === 'header' && (!/^[ -~]{1,512}$/.test(value) || value !== value.trim()))
          throw Error(name + ' 的固定值应为不含首尾空格的可见 ASCII 文本，最多 512 个字符。')
      }
      if (row.sourceStep !== undefined && (row.from !== 'previous' || !Number.isInteger(row.sourceStep)))
        throw Error(row.name + ' 的来源步骤无效，请重新选择参数来源。')
      if (row.from === 'previous') {
        const parent = sourceIndex(row, index)
        if (parent < 0 || parent >= index || !chain[parent].outputs.some(output => output.alias === row.value))
          throw Error('请为 ' + row.name + ' 重新选择有效的上游步骤与输出别名。')
      }
      if (['idempotencyKey', 'runId'].includes(row.from) && (!write || !['query', 'body'].includes(row.in)))
        throw Error('幂等键和运行编号仅可绑定到写操作的 Query 或 Body。')
    }
    if (step.responsePath && !validField(step.responsePath, 8)) throw Error('请检查记录位置，可留空或填写点分字段路径。')
    const owners = Object.values(step.owner)
    if (owners.some(key => !validField(key)) || new Set(owners.map(key => key.toLowerCase())).size !== 3) throw Error('请分别指定企业、员工和业务单号三个不同的归属字段。')
    if (step.outputs.length < 1 || step.outputs.length > 16) throw Error('请保留 1 至 16 个响应输出字段。')
    if (identity(step.owner.tenant, step.owner) !== 'tenant' || identity(step.owner.user, step.owner) !== 'user' ||
        identity(step.owner.id, step.owner)) throw Error('请核对归属字段。企业或员工标识不能作为业务单号。')
    const aliases = new Set()
    for (const { field, alias } of step.outputs) {
      if (!validField(field) || !namePattern.test(alias) || !safePart(alias)) throw Error('请检查响应字段和输出别名。')
      if (identity(field, step.owner) || identity(alias, step.owner) || reserved(field) || reserved(alias))
        throw Error('业务输出不能包含身份字段、幂等键或运行编号。')
      if (aliases.has(alias.toLowerCase())) throw Error('输出别名不能重复。')
      aliases.add(alias.toLowerCase())
    }
    if (write) {
      if (step.method !== 'POST' && !step.params.some(referencesId))
        throw Error('更新或删除时请提供与响应单号字段同名的必填参数，或使用 id。')
      const keys = references(receiptPath)
      if (!validPath(receiptPath) || new Set(keys).size !== keys.length || !keys.includes('idempotencyKey') ||
          keys.some(name => !['idempotencyKey', 'runId', 'tenantId', 'userId'].includes(name)))
        throw Error('请填写含 {idempotencyKey} 的回执 GET 路径。')
      if (!['tenant', 'user'].every(from => step.params.some(param => param.from === from)))
        throw Error('写操作必须同时绑定当前企业和当前员工。')
    }
  }
  if (chain.length > maxSteps) throw Error('一个流程最多支持 6 个步骤。')
  const streams = streamInputs(chain), incoming = chain.map(parents)
  chain.forEach((step, index) => {
    try {
      verify(step, index)
      if (streams[index].length > 1) throw Error('汇合时最多可引用一条逐项处理的分支，其余分支须返回单条记录。')
      if ((step.eachLimit !== undefined || step.onError !== undefined) && !streams[index].length)
        throw Error('循环设置需要列表输入，请重新选择上游字段或清除循环设置。')
      if (step.eachLimit !== undefined && (!Number.isInteger(step.eachLimit) || step.eachLimit < 1 || step.eachLimit > 50))
        throw Error('循环上限请填写 1 至 50 的整数，或留空。')
      if (step.onError !== undefined && step.onError !== 'skip') throw Error('请选择有效的异常处理方式。')
    } catch (error) { throw Object.assign(Error('第 ' + (index + 1) + ' 步 · ' + error.message), { index }) }
  })
  const used = new Set([chain.length - 1])
  for (let i = chain.length - 1; i >= 0; i--) {
    if (!used.has(i)) throw Object.assign(Error('第 ' + (i + 1) + ' 步未汇入最终请求，请在后续节点引用它的输出或移除此步骤。'), { index: i })
    for (const id of incoming[i]) used.add(id)
  }
  validateAfter(review?.after, chain.at(-1), writeApps)
}

function parameterRow(row, step, upstream, outputs, redraw, drop) {
  const location = sections[row.in]
  const name = input(location + ' 参数名', row.name, row.in === 'header' ? 'X-Region' : '参数名', value => { row.name = value })
  name.readOnly = row.in === 'path'
  const sources = { ...sourceNames }
  if (!upstream.length) delete sources.previous
  if (step.method === 'GET' || !['query', 'body'].includes(row.in)) {
    delete sources.idempotencyKey
    delete sources.runId
  }
  if (upstream.length === 1 && upstream[0].list) sources.previous = '前置结果 · 每项'
  if (!Object.hasOwn(sources, row.from)) sources[row.from] = sourceNames[row.from] + '（不可用）'
  const from = select(location + ' 参数来源', row.from, sources, value => {
    row.from = value
    delete row.sourceStep
    if (value === 'previous') delete step.independent
    delete row.value
    if (row.from === 'input') row.value = row.name.replace(/[.-]/g, '_').slice(0, 63)
    if (row.from === 'constant' || row.from === 'previous') row.value = ''
    if (row.from !== 'input') row.required = true
    if (['tenant', 'user', 'idempotencyKey', 'runId'].includes(row.from)) row.type = 'string'
    redraw()
  })
  const type = select(location + ' 参数类型', row.type, choices(types), value => { row.type = value })
  type.disabled = ['idempotencyKey', 'runId'].includes(row.from)
  let value
  if (row.from === 'previous') {
    const values = { '': '选择上游步骤与输出' }
    const current = outputOptions(values, outputs, row, upstream.length)
    value = select('前置输出别名', current, values, key => {
      if (key !== 'unset') bindOutput(step, row, upstream.length, key ? outputs[Number(key.slice(3))] : undefined)
    })
    if (values.unset) value.lastChild.disabled = true
  } else if (row.from === 'input' || row.from === 'constant') {
    const caption = row.from === 'input' ? '员工输入名' : '固定值'
    value = input(location + ' ' + caption, row.value ?? '', caption, key => { row.value = key }, row.from === 'input' ? 63 : 4096)
    if (row.from === 'input') name.addEventListener('change', () => {
      if (value.value) return
      const suggested = suggest(row.in, row.name, row.type, row.required)
      if (suggested.from === 'input') value.value = row.value = suggested.value
      else {
        delete row.value
        Object.assign(row, suggested)
        redraw()
      }
    })
  } else value = element('small', 'hd-bound', '服务端注入')
  const required = check('必填', row.required, enabled => { row.required = enabled })
  required.firstChild.disabled = row.in === 'path'
  return box('hd-param', entry('参数名', name), entry('来源', from), entry('变量名或值', value),
    entry('类型', type), required, row.in === 'path' ? null : remove(location + ' 参数 ' + row.name, drop))
}

let counter = 0
function responseEditor(step, fields, before, updateAliases) {
  const root = box('hd-stack hd-reply')
  const options = document.createElement('datalist')
  options.id = 'hd-fields-' + ++counter
  const field = (...args) => {
    const control = input(...args)
    control.setAttribute('list', options.id)
    return control
  }
  function paint() {
    const list = step.method === 'GET' ? check(before ? '列表响应 · 逐条执行后续步骤' : '列表响应', step.list,
      value => { step.list = value }) : null
    const path = input('记录位置', step.responsePath, '留空取根对象，例如 data.records', value => { step.responsePath = value }, 256)
    const owners = box('hd-owners', ...Object.entries(ownerLabels).map(([key, caption]) =>
      label(caption, field(caption, step.owner[key], { user: 'userId', tenant: 'tenantId', id: 'id' }[key],
        value => { step.owner[key] = value }))))
    options.replaceChildren(...fields.map(value => new Option(value, value)))
    const rows = box('hd-outputs')
    const amount = element('small', '')
    const title = before ? '供后续步骤引用的字段' : '返回给调用方的字段'
    const add = button('＋ 输出字段', () => {
      step.outputs.push({ field: '', alias: '', transform: 'keep' })
      paintRows()
      rows.lastChild.querySelector('input').focus()
    })
    function paintRows() {
      amount.textContent = step.outputs.length + ' / 16'
      add.disabled = step.outputs.length >= 16
      rows.replaceChildren(...step.outputs.map((row, i) => {
        const property = field('响应字段', row.field, 'customer.name', value => {
          if (row.field !== value) delete row.contract
          row.field = value
        })
        const alias = input('输出别名', row.alias, 'customer_name', value => { row.alias = value; updateAliases() }, 63)
        property.onchange = () => {
          if (!alias.value) {
            alias.value = row.alias = row.field.replace(/[.-]/g, '_').slice(0, 63)
            updateAliases()
          }
        }
        const transform = select('响应转换', row.transform, transforms, value => { row.transform = value })
        return box('hd-output', entry('响应字段', property), entry('输出别名', alias), entry('转换', transform),
          remove('输出字段 ' + (row.field || i + 1), () => { step.outputs.splice(i, 1); paintRows(); updateAliases() }))
      }))
    }
    paintRows()
    const sample = Object.assign(document.createElement('textarea'), { rows: 3, maxLength: 1024 * 1024,
      spellcheck: false, placeholder: '粘贴脱敏的 JSON 响应，列表使用首条记录推断。仅在本地解析。' })
    sample.setAttribute('aria-label', '脱敏响应样例')
    const error = element('small', 'hd-error')
    error.setAttribute('role', 'alert')
    const extract = button('替换响应映射', () => {
      try {
        const result = sampleFields(sample.value)
        if (result.response.list && step.method !== 'GET') throw Error('写操作请提供单条记录。')
        Object.assign(step, result.response)
        fields.splice(0, fields.length, ...result.fields)
        paint()
        updateAliases()
      } catch (e) { error.textContent = e.message }
    })
    root.replaceChildren(box('hd-row', element('strong', '', '响应映射'), list),
      element('details', 'hd-sample', element('summary', '', '从脱敏样例提取字段'), box('hd-stack', sample, error, box('hd-row', extract))),
      label('记录位置', path), owners, options, note('响应字段相对单条记录填写。系统逐条核对归属，仅返回下方映射的业务字段。'),
      box('hd-row', element('strong', '', title), amount, add), rows)
  }
  paint()
  return root
}

function conditionEditor(step, previous, changed) {
  const root = box('hd-stack hd-condition')
  function draw() {
    const rule = step.when
    const mode = select('执行条件', !rule ? 'all' : rule.otherwise === undefined ? 'filter' : 'branch', {
      all: '始终执行', filter: '满足条件时执行', branch: '按条件选择路径',
    }, value => {
      if (value === 'all') delete step.when
      else {
        delete step.independent
        step.when ??= { field: previous.outputs[0]?.alias ?? '', op: 'eq', value: '' }
        if (value === 'branch') step.when.otherwise ??= ''
        else delete step.when.otherwise
      }
      draw()
      changed()
    })
    const line = box('hd-row', element('strong', '', '执行条件'), mode)
    root.replaceChildren(line)
    if (!rule) return
    const aliases = previous.outputs.map(output => output.alias).filter(Boolean)
    const clauses = [rule, ...(rule.extra ?? [])]
    if (clauses.length > 1)
      line.append(select('条件组合方式', rule.mode ?? 'all', { all: '全部满足（AND）', any: '任一满足（OR）' },
        value => { rule.mode = value }))
    const add = button('＋ 添加条件', () => {
      if (clauses.length >= 4) return
      const field = aliases.find(name => !clauses.some(c => c.field === name)) ?? aliases[0] ?? ''
      rule.extra ??= []
      rule.extra.push({ field, op: 'eq', value: '' })
      draw()
      changed()
      root.querySelector('.hd-comparison:last-of-type input')?.focus()
    }, 'hd-action')
    add.disabled = clauses.length >= 4
    line.append(add)
    for (const [i, clause] of clauses.entries()) {
      const options = { '': '选择前置别名', ...choices(aliases) }
      if (clause.field && !aliases.includes(clause.field)) options[clause.field] = clause.field + '（已失效）'
      const suffix = i ? ' ' + (i + 1) : ''
      const left = select('条件字段' + suffix, clause.field, options, value => { clause.field = value })
      const operator = select('条件运算' + suffix, clause.op, operators, value => { clause.op = value; draw(); changed() })
      const right = input('比较值' + suffix, clause.value, numeric(clause.op) ? '例如 100' : '例如 open',
        value => { clause.value = value }, 4096)
      const drop = clauses.length > 1 ? remove('条件 ' + (i + 1), () => {
        if (!i) Object.assign(rule, rule.extra.shift())
        else rule.extra.splice(i - 1, 1)
        if (!rule.extra.length) {
          delete rule.mode
          delete rule.extra
        }
        draw()
        changed()
      }) : null
      root.append(box('hd-comparison', entry('上一步输出', left), entry('运算', operator), entry('比较值', right), drop))
    }
    const compare = '大小按数字比较，文本区分大小写。'
    if (rule.otherwise === undefined)
      root.append(note(compare + '不匹配时跳过当前记录，不发送请求。最终以列表返回匹配结果。'))
    else root.append(label('条件不成立时的备用路径', input('备用路径', rule.otherwise,
      '/tenants/{tenantId}/archived', value => { rule.otherwise = value }, 2048)),
      note(compare + '满足条件时使用上面的请求路径。两条路径共用参数、认证和响应映射。'))
  }
  draw()
  return root
}

function loopEditor(step, redraw) {
  const limit = input('循环上限', step.eachLimit ?? '', '全部', value => {
    if (limit.validity.badInput) step.eachLimit = NaN
    else if (!value) delete step.eachLimit
    else step.eachLimit = Number(value)
  })
  Object.assign(limit, { type: 'number', min: '1', max: '50', step: '1' })
  const errors = select('异常处理', step.onError ?? 'stop', {
    stop: '失败时停止', skip: '仅 500 / 502 / 503 跳过当条',
  }, value => {
    if (value === 'skip') step.onError = value
    else delete step.onError
  })
  const clear = button('清除循环设置', () => {
    delete step.eachLimit
    delete step.onError
    redraw()
  }, 'hd-action')
  const root = box('hd-stack hd-loop', box('hd-row', element('strong', '', '逐条循环'),
    label('只取前 N 条', limit), label('异常处理', errors), clear),
    note('先取前 1–50 条，再逐条判断条件。留空处理所有记录，流程共用 24 次调用额度。权限、超时或响应校验失败始终停止。'))
  return root
}

function retryEditor(step) {
  const retries = select('异常重试', String(step.retry ?? 0), {
    0: '不重试', 1: '重试 1 次', 2: '重试 2 次',
  }, value => {
    if (value === '0') delete step.retry
    else step.retry = Number(value)
  })
  return box('hd-row hd-retry', element('strong', '', '异常重试'), retries,
    note('仅 GET 返回 500、502 或 503 时重试，计入 24 次调用上限。仍失败时按本步策略处理，默认停止。'))
}

export function httpDesigner({ root, plan, onChange, onDocument, writeApps = [], services = [], primaryLabel = '主系统', onServicesChange }) {
  const systems = Object.fromEntries([['', primaryLabel], ...services.map(({ id, label }) => [id, label || id])])
  const area = box('hd')
  const steps = box('hd-stack')
  const notice = note('')
  notice.setAttribute('role', 'status')
  const overview = box('hd-row hd-summary')
  const heading = element('strong', 'hd-kicker')
  const summary = note('')
  const diagnostic = note('')
  diagnostic.setAttribute('role', 'status')
  let chain, selected, receiptPath, legacy, lastServices, undoEdit, review
  let linking = false
  const repair = check('自动适配 GET 响应层级', false, () => changed())
  const allowRepair = repair.querySelector('input')
  const maintenance = box('hd-row hd-maintenance', repair,
    note('仅当原层级缺失且唯一替代路径通过字段与归属复验时，本次查询才会采用新路径。原配置保持不变。'))
  const title = input('审批标题', '', '例如 工单升级审批', value => {
    review.label = value
    changed()
  }, 60)
  const after = afterEditor({ element, box, label, note, select, button, apps: writeApps, changed })
  function toggleReview(action, index) {
    if (!review) {
      restructure(() => { review = { label: '业务审批' } })
      notice.textContent = '已添加人工审批，请核对审批标题与审批后动作。'
      approval.hidden = false
    } else approval.hidden = action ? false : !approval.hidden
    changed(false)
    if (action) after.focus(action, index)
    else if (!approval.hidden) {
      title.focus({ preventScroll: true })
      title.select()
      approval.scrollIntoView({ block: 'nearest' })
    }
  }
  const configure = button('＋ 人工审批', () => toggleReview(), 'hd-action')
  const removeReview = button('移除审批', () => {
    restructure(() => { review = undefined })
    notice.textContent = '已移除人工审批，流程仅返回查询结果。'
  }, 'hd-action hd-remove-step')
  const approval = box('hd-stack hd-approval', box('hd-row', element('strong', '', '审批标题'), title, removeReview),
    note('整批结果共用一张审批单。末步原样输出的业务单号会列在单据中。空结果或跳过异常记录时不提交。'),
    after.panel)
  approval.hidden = true
  const canvas = httpCanvas({
    element, box, button, note, select, sections, operators, systems,
    onSelect(i, edge) {
      approval.hidden = true
      linking = edge && linking !== edge ? edge : false
      selected = i
      redraw(false)
      canvas.focus(selected, linking)
    },
    onReview: toggleReview, writeApps,
    onMove: move,
    onLink(i, row, output) {
      if (output) bindOutput(chain[i], row, i, output)
      else {
        delete row.sourceStep
        row.from = 'input'
        row.value = row.name.replace(/[.-]/g, '_').slice(0, 63)
      }
      locations.set(chain[i], row.in)
      notice.textContent = '第 ' + (i + 1) + ' 步 · ' + sections[row.in] + '.' + row.name +
        (output ? ' 已绑定第 ' + (output.index + 1) + ' 步的 ' + output.alias : ' 已改为员工填写')
      redraw()
    },
  })
  const undo = button('撤销结构调整', () => {
    if (!undoEdit) return
    chain = undoEdit.chain
    selected = undoEdit.selected
    receiptPath = undoEdit.receiptPath
    review = undoEdit.review
    allowRepair.checked = undoEdit.allowRepair
    approval.hidden = true
    linking = false
    notice.textContent = '已恢复上一步的流程结构。'
    redraw()
    canvas.focus(selected, false)
  }, 'hd-action')
  const rail = box('hd-flow hd-stack', box('hd-row', heading, summary, configure, undo), canvas.panel, approval, maintenance, diagnostic)
  const fields = new WeakMap()
  const locations = new WeakMap()

  function changed(notify = true) {
    if (notify) undoEdit = undefined
    undo.hidden = !undoEdit
    const independence = steps.querySelector('.hd-independent input')
    if (independence) {
      const current = chain[selected]
      independence.checked = !!current.independent
      independence.disabled = !current.independent && (!!current.when || current.params.some(p => p.from === 'previous'))
    }
    const loop = steps.querySelector('.hd-loop')
    if (loop) {
      const current = chain[selected]
      loop.hidden = !streamInputs(chain)[selected].length && current.eachLimit === undefined && current.onError === undefined
    }
    const used = [...new Set(chain.map(step => step.service).filter(Boolean))].sort()
    const signature = used.join(',')
    if (lastServices !== signature) {
      lastServices = signature
      onServicesChange?.(used)
    }
    const names = [...new Set(chain.flatMap(step => step.params.filter(p => p.from === 'input' && p.value).map(p => p.value)))]
    overview.replaceChildren(element('strong', '', '员工填写'), ...(names.length ? names.map(key => element('code', '', key)) : [note('无需额外输入')]))
    const write = chain[0].method !== 'GET'
    const many = chain.some(s => s.list || (s.when && s.when.otherwise === undefined))
    const limit = chain.length > 1 ? ' · 最多 24 次调用' + (chain.some(s => s.onError === 'skip') ? ' · 已设异常跳过' : '') : ''
    const count = new Set(chain.map(step => step.service ?? '')).size
    configure.hidden = maintenance.hidden = write
    if (write) allowRepair.checked = false
    if (!review) approval.hidden = true
    if (review && title.value !== review.label) title.value = review.label
    removeReview.textContent = review?.after ? '移除审批和后续操作' : '移除审批'
    if (review && !approval.hidden) after.draw(review, chain.at(-1))
    configure.textContent = !review ? '＋ 人工审批' : approval.hidden ? '配置人工审批' : '收起审批设置'
    configure.setAttribute('aria-expanded', String(!approval.hidden))
    heading.textContent = write ? '写入请求' : '查询流程 · ' + chain.length + ' / ' + maxSteps + (count > 1 ? ' · ' + count + ' 个系统' : '')
    summary.textContent = write ? '独立提交，审批后执行' : '返回' + (many ? '列表' : '单条记录') + limit
    docs.target(selected, !write && chain.length < maxSteps && !!chain[0].path)
    let issue
    try { validate(chain, receiptPath, systems, review, writeApps) } catch (error) { issue = error }
    const empty = chain.length === 1 && !chain[0].path && !chain[0].params.length
    diagnostic.textContent = empty ? '可先从 OpenAPI 导入接口，也可直接填写请求路径。' : issue?.message ?? ''
    diagnostic.classList.toggle('hd-error', !empty && !!issue)
    canvas.draw(chain, selected, linking, empty ? undefined : issue?.index, review, !approval.hidden)
    if (notify) onChange?.()
  }

  function insert(index, value = blank()) {
    if (chain.length >= maxSteps || chain[0].method !== 'GET' || value.method !== 'GET')
      throw Error('查询流程最多支持 6 个 GET 步骤，写入须独立配置。')
    chain.splice(index, 0, value)
    selected = index
  }

  function restructure(change) {
    const before = chain.slice()
    const saved = { chain: structuredClone(chain), selected, receiptPath, review: structuredClone(review), allowRepair: allowRepair.checked }
    saved.chain.forEach((copy, i) => {
      for (const map of [fields, locations]) if (map.has(before[i])) map.set(copy, map.get(before[i]))
    })
    change()
    // Bind by object identity through an edit. A missing source must never
    // fall back to a different request that happens to use the same alias.
    const invalid = []
    chain.forEach((step, index) => {
      const old = before.indexOf(step)
      if (old < 0) return
      for (const row of step.params) {
        if (row.from !== 'previous') continue
        const source = chain.indexOf(before[sourceIndex(row, old)])
        delete row.sourceStep
        if (source < 0) row.value = ''
        else if (source !== index - 1) row.sourceStep = source + 1
        if (source < 0 || source >= index) invalid.push('第 ' + (index + 1) + ' 步的 ' + row.name)
      }
      if (step.when && before[old - 1] !== chain[index - 1]) {
        for (const clause of [step.when, ...(step.when.extra ?? [])]) clause.field = ''
        invalid.push('第 ' + (index + 1) + ' 步的执行条件')
      }
      if (!index) delete step.independent
      else if (!old && !step.when && !step.params.some(p => p.from === 'previous')) step.independent = true
    })
    if (review?.after && before.at(-1) !== chain.at(-1)) {
      // Reordering must not silently redirect an approved write to another
      // query whose projection happens to contain the same alias.
      const { levels, autoResume } = review.after
      review.after = { app: '', bindings: [], ...(levels && { levels }), ...(autoResume && { autoResume }) }
      invalid.push('审批后写入与补偿操作')
    }
    linking = false
    notice.textContent = invalid.length ? '来源已移除或顺序已改变，请重新绑定' + invalid.join('、') + '。' :
      '步骤已更新，已有参数仍引用原来的请求。请将新增分支汇入最终请求。'
    redraw()
    undoEdit = saved
    undo.hidden = false
    canvas.focus(selected, false)
  }

  function move(from, to) {
    if (from === to || !chain[from] || !chain[to]) return
    restructure(() => {
      const [step] = chain.splice(from, 1)
      chain.splice(to, 0, step)
      selected = to
    })
  }

  function redraw(notify = true) {
    const step = chain[selected]
    const write = step.method !== 'GET'
    const last = selected === chain.length - 1
    const controls = box('hd-row hd-toolbar', element('strong', 'hd-kicker',
      '第 ' + (selected + 1) + ' 步 · ' + (last ? '主请求' : '前置查询')))
    let pendingDelete = false
    function tool(label, disabled, action) {
      const control = button(label, action, 'hd-action')
      control.disabled = disabled
      controls.append(control)
    }
    if (!write) {
      const full = chain.length >= maxSteps
      tool('＋ 前插 GET', full, () => restructure(() => insert(selected)))
      tool('＋ 后接 GET', full, () => restructure(() => insert(selected + 1)))
      tool('＋ 独立查询', full, () => restructure(() => insert(Math.max(1, chain.length - 1), { ...blank(), independent: true })))
      if (chain.length > 1) {
        tool('前移', !selected, () => move(selected, selected - 1))
        tool('后移', last, () => move(selected, selected + 1))
        const cancel = button('取消', () => {
          pendingDelete = false
          cancel.hidden = true
          remove.textContent = '删除'
        }, 'hd-action')
        cancel.hidden = true
        const remove = button('删除', () => {
          if (!pendingDelete) {
            pendingDelete = true
            cancel.hidden = false
            remove.textContent = '确认删除第 ' + (selected + 1) + ' 步'
            return
          }
          restructure(() => {
            chain.splice(selected, 1)
            selected = Math.min(selected, chain.length - 1)
          })
        }, 'hd-action hd-remove-step')
        controls.append(remove, cancel)
      }
    }
    steps.replaceChildren(editor(step, controls))
    if (write) {
      const path = input('回执 GET 路径', receiptPath, '/receipts/{idempotencyKey}', value => { receiptPath = value }, 2048)
      steps.append(box('hd-stack hd-warning', element('strong', '', '写入审批与回执'),
        note('写入需审批。系统注入 Idempotency-Key 和 X-Run-Id，请绑定当前企业和员工，并确保业务系统按幂等键去重。'),
        label('回执 GET 路径', path),
        note('路径中必须有 {idempotencyKey}，还可用 {tenantId}、{userId} 和 {runId}。写入响应及查回的回执顶层需包含原 idempotencyKey、runId 和完成标志 status = completed，业务结果使用相同映射。')))
    }
    changed(notify)
  }

  function editor(step, controls) {
    const panel = box('hd-step hd-stack')
    const upstream = chain.slice(0, selected)
    const previous = upstream.at(-1)
    const outputs = upstreamFields(upstream, systems)
    let active = locations.get(step) ?? ['body', 'query', 'path', 'header'].find(key => step.params.some(row => row.in === key)) ?? 'path'
    const method = select('请求方法', step.method, choices(methods), value => {
      step.method = value
      if (value !== 'GET') {
        for (const output of step.outputs) delete output.contract
        step.list = false
        delete step.service
        delete step.retry
      }
      if (value === 'GET' && !step.params.some(row => row.in === 'body')) locations.delete(step)
      redraw()
    })
    method.disabled = chain.length > 1 || !!review
    if (review) method.title = '含人工审批的查询不能改为写操作，请单独配置写入。'
    const path = input(selected < chain.length - 1 ? '前置查询路径' : '主请求路径', step.path,
      '/tenants/{tenantId}/tickets/{ticketId}', value => {
        step.path = value
        syncPath(step)
        if (active === 'path') paint()
        else counts()
      }, 2048)
    const tabs = box('hd-tabs')
    const rows = box('hd-params')
    const hint = note('')
    const add = button('', () => {
      step.params.push(suggest(active, ''))
      paint()
      rows.lastChild.querySelector('input').focus()
    })
    const empty = note('')
    const buttons = Object.fromEntries(Object.keys(sections).map(key =>
      [key, button('', () => { active = key; locations.set(step, key); paint() }, 'hd-tab')]))
    tabs.append(...Object.values(buttons))
    function counts() {
      for (const [key, tab] of Object.entries(buttons)) {
        const count = step.params.filter(row => row.in === key).length
        tab.textContent = sections[key] + ' · ' + count
        tab.setAttribute('aria-pressed', String(active === key))
        tab.disabled = key === 'body' && step.method === 'GET' && !count
      }
    }
    function paint() {
      counts()
      const visible = step.params.filter(row => row.in === active)
      hint.textContent = hints[active]
      empty.textContent = !visible.length && active === 'path' ? '当前路径没有占位符。' : ''
      add.hidden = active === 'path' || (active === 'body' && step.method === 'GET')
      add.disabled = step.params.length >= 64
      add.textContent = '＋ ' + sections[active] + ' 参数'
      rows.replaceChildren(...visible.map(row => parameterRow(row, step, upstream, outputs, paint,
        () => { step.params.splice(step.params.indexOf(row), 1); paint() })))
    }
    paint()
    if (!fields.has(step)) fields.set(step, [])
    const service = step.method === 'GET' && services.length
      ? select('本步骤业务系统', step.service ?? '', systems, id => {
        if (id) step.service = id
        else delete step.service
        notice.textContent = '已更改第 ' + (selected + 1) + ' 步所属系统，请核对该系统的服务地址、认证与字段授权。'
        changed()
      }) : null
    panel.append(controls, box('hd-url' + (service ? ' hd-with-service' : ''), service, method, path))
    if (step.method === 'GET') panel.append(retryEditor(step), loopEditor(step, redraw))
    if (previous) {
      const match = button('绑定同名输入', () => {
        const matched = [], ambiguous = []
        for (const row of step.params) {
          if (row.from !== 'input') continue
          const options = outputs.filter(output => output.alias === row.name)
          if (options.length > 1) ambiguous.push(row.name)
          if (options.length !== 1) continue
          bindOutput(step, row, selected, options[0])
          matched.push(row)
        }
        if (matched.length) {
          active = matched[0].in
          locations.set(step, active)
          paint()
          changed()
        }
        feedback.textContent = (matched.length ? '已绑定 ' + matched.map(p => p.name).join('、') + '，请核对类型和用途。' : '') +
          (ambiguous.length ? ambiguous.join('、') + ' 有多个来源，请在上游映射中手动选择。' :
            matched.length ? '' : '没有同名员工输入，请手动选择前置结果。')
      })
      const feedback = note('')
      const edit = button('编辑上游映射', () => {
        linking = 'all'
        redraw(false)
        canvas.panel.querySelector('.hd-inspector').scrollIntoView({ block: 'nearest' })
      }, 'hd-action')
      const independent = check('独立起点', !!step.independent, enabled => {
        if (enabled) step.independent = true
        else delete step.independent
      })
      independent.classList.add('hd-independent')
      const bindings = box('hd-row hd-summary', element('strong', '', '上游输出'),
        ...outputs.slice(0, 6).map(o => element('code', '', (o.index + 1) + ' · ' + o.alias)),
        outputs.length > 6 ? note('共 ' + outputs.length + ' 项') : null,
        outputs.length ? match : note('请先配置上游请求的输出别名。'), edit)
      panel.append(bindings, feedback, box('hd-row', independent,
        note('无上游字段和条件的查询可独立执行。请在后续步骤汇合，最多一路可逐项传入。')),
        conditionEditor(step, previous, changed))
    } else if (step.when) {
      panel.append(box('hd-row hd-warning', note('第一步不能引用前置条件。请调整顺序或移除此条件。'),
        button('移除执行条件', () => { delete step.when; redraw() })))
    }
    panel.append(tabs, hint, empty, rows, box('hd-row', add),
      responseEditor(step, fields.get(step), selected < chain.length - 1, changed))
    return panel
  }

  const docs = importer(({ step, fields: names, warnings }, after) => {
    if (review && step.method !== 'GET') throw Error('含人工审批的查询不能替换为写操作，请单独配置写入。')
    if (chain.length > 1 && step.method !== 'GET') throw Error('多步查询仅支持 GET。请单独为写操作新建连接器。')
    if (!validPath(step.path)) throw Error('路径必须由固定段和独占路径段的参数组成。')
    syncPath(step)
    fields.set(step, names)
    restructure(() => {
      if (after) insert(chain.length, step)
      else {
        if (step.method === 'GET' && chain[selected].service) step.service = chain[selected].service
        if (chain[selected].independent) step.independent = true
        chain[selected] = step
        receiptPath = ''
      }
    })
    notice.textContent = ['已导入第 ' + (selected + 1) + ' 步，请核对参数、归属与输出。', notice.textContent, ...warnings].join(' ')
  }, (doc, method, path) => onDocument?.(doc, method, path, chain?.[selected]?.service))

  function load(value) {
    const initialized = !!chain
    const copy = structuredClone(value ?? { request: blank() })
    if (copy.before && copy.steps) throw Error('不能同时使用两种前置查询格式。')
    legacy = !!copy.before
    chain = [...(copy.steps ?? (legacy ? [copy.before] : [])), copy.request]
    selected = 0
    linking = false
    review = copy.review
    allowRepair.checked = copy.autoRepairResponse === true
    approval.hidden = true
    receiptPath = copy.receiptPath ?? ''
    notice.textContent = ''
    docs.reset()
    redraw(initialized)
  }
  function read() {
    try { validate(chain, receiptPath, systems, review, writeApps) }
    catch (error) {
      if (error.index !== undefined) {
        selected = error.index
        linking = false
        redraw(false)
        canvas.focus(selected, false)
      } else if (review && approval.hidden) toggleReview()
      throw error
    }
    return snapshot()
  }
  function selectStep(index) {
    if (!Number.isInteger(index) || !chain[index]) return false
    selected = index
    linking = false
    approval.hidden = true
    redraw(false)
    canvas.focus(selected, false)
    return true
  }
  function snapshot() {
    const request = chain.at(-1)
    const result = { request, ...(request.method !== 'GET' && { receiptPath }), ...(review && { review }) }
    if (request.method === 'GET' && allowRepair.checked) result.autoRepairResponse = true
    if (legacy && chain.length === 2 && !chain[0].list && !request.when) result.before = chain[0]
    else if (chain.length > 1) result.steps = chain.slice(0, -1)
    return structuredClone(result)
  }
  // Changes from native controls bubble after each state update. Also account for row add/remove clicks.
  steps.addEventListener('input', event => { if (event.target.tagName === 'INPUT') changed() })
  steps.addEventListener('change', () => changed())
  steps.addEventListener('click', event => { if (event.target.closest('.hd-remove, .compact')) changed() })
  area.append(docs.panel, notice, rail, steps, overview)
  root.replaceChildren(area)
  load(plan)
  function updateSystems(labels) {
    Object.assign(systems, labels)
    const select = steps.querySelector('.hd-with-service select')
    if (select) for (const option of select.options) option.textContent = systems[option.value]
    changed(false)
  }
  function validatePlan(value) {
    if (value.before && value.steps) throw Error('不能同时使用两种前置查询格式。')
    validate([...(value.steps ?? (value.before ? [value.before] : [])), value.request], value.receiptPath ?? '', systems, value.review, writeApps)
  }
  return { read, snapshot, load, selectStep, updateSystems, validate: validatePlan }
}
