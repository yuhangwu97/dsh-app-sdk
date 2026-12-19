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

function importer(apply) {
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
  let options = []
  let fileVersion = 0
  function status(message, error = false) {
    info.textContent = message
    info.classList.toggle('hd-error', error)
  }
  function filter() {
    operations.replaceChildren()
    const term = search.value.trim().toLowerCase()
    options.forEach(({ method, path, name }, i) => {
      const title = [method, path, name].join(' ').trim()
      if (title.toLowerCase().includes(term)) operations.add(new Option(title, String(i)))
    })
    if (!operations.length) operations.add(new Option('没有匹配的操作', ''))
  }
  function clear() {
    ++fileVersion
    options = []
    results.hidden = true
    status('')
  }
  function parse() {
    clear()
    try {
      options = httpOperations(text.value)
      search.value = ''
      filter()
      results.hidden = false
      status('找到 ' + options.length + ' 个操作。应用后将替换目标步骤的参数与响应映射。')
    } catch (error) { status(error.message, true) }
  }
  matches.append(...['主请求', '前置查询'].map((name, index) => button('替换' + name, () => {
    const operation = options[operations.value]
    if (!operation) return status('请先选择操作。', true)
    try {
      const imported = operation.read()
      apply(imported, index === 1)
      text.value = file.value = ''
      clear()
      panel.open = false
    } catch (error) { status(error.message, true) }
  })))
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
  clear()
  panel.append(element('summary', '', '从 OpenAPI JSON 导入'),
    box('hd-stack', note('仅在浏览器读取文档，不导入服务器地址、凭据、示例或默认值。'),
      text, box('hd-row', file, button('解析接口', parse)), results, info))
  return panel
}

function syncPath(step) {
  const params = step.params.filter(param => param.in !== 'path')
  const slots = [...new Set(references(step.path))]
  step.params = [...slots.map(name => step.params.find(param => param.in === 'path' && param.name === name) ??
    suggest('path', name)), ...params]
}

function validate(plan) {
  const inputs = new Map()
  function verify(step, before) {
    const refs = references(step.path)
    if (!validPath(step.path) || new Set(refs).size !== refs.length) throw Error('请检查路径。每个占位符需独占一段且只出现一次。')
    const write = step.method !== 'GET'
    if (before && (write || step.list)) throw Error('前置查询仅支持单条 GET。')
    if (write && (plan.before || step.list)) throw Error('写操作仅支持单条响应，请关闭前置查询和列表模式。')
    const named = new Set()
    const compact = name => name.replace(/[_.-]/g, '').toLowerCase()
    const reserved = name => ['runid', 'idempotencykey'].includes(compact(name.split('.').at(-1)))
    const ids = ['id', compact(step.owner.id), compact(step.owner.id.split('.').at(-1))]
    const referencesId = row => ids.includes(compact(row.name))
    if (!before && plan.before && !step.params.some(p => p.from === 'previous'))
      throw Error('请将主请求的一个参数来源设置为「前置结果」，选择需要引用的输出。')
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
        inputs.set(row.value, row.type)
        if (inputs.size > 32) throw Error('员工输入合计不能超过 32 项。')
      }
      if (row.from === 'constant' && !row.value?.trim()) throw Error('请补充 ' + row.name + ' 的固定值。')
      if (row.from === 'previous' && (before || !plan.before?.outputs.some(output => output.alias === row.value)))
        throw Error('请检查 ' + row.name + ' 引用的前置查询输出别名。')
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
      const keys = references(plan.receiptPath)
      if (!validPath(plan.receiptPath) || new Set(keys).size !== keys.length || !keys.includes('idempotencyKey') ||
          keys.some(name => !['idempotencyKey', 'runId', 'tenantId', 'userId'].includes(name)))
        throw Error('请填写含 {idempotencyKey} 的回执 GET 路径。')
      if (!['tenant', 'user'].every(from => step.params.some(param => param.from === from)))
        throw Error('写操作必须同时绑定当前企业和当前员工。')
    }
  }
  if (plan.before) verify(plan.before, true)
  verify(plan.request, false)
}

function parameterRow(row, step, previous, redraw, drop) {
  const location = sections[row.in]
  const name = input(location + ' 参数名', row.name, row.in === 'header' ? 'X-Region' : '参数名', value => { row.name = value })
  name.readOnly = row.in === 'path'
  const sources = { ...sourceNames }
  if (!previous) delete sources.previous
  if (step.method === 'GET' || !['query', 'body'].includes(row.in)) {
    delete sources.idempotencyKey
    delete sources.runId
  }
  if (!Object.hasOwn(sources, row.from)) sources[row.from] = sourceNames[row.from] + '（不可用）'
  const from = select(location + ' 参数来源', row.from, sources, value => {
    row.from = value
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
    const aliases = previous?.outputs.map(output => output.alias).filter(Boolean) ?? []
    const values = { '': '选择前置别名', ...choices(aliases) }
    if (row.value && !aliases.includes(row.value)) values[row.value] = row.value + '（已失效）'
    value = select('前置输出别名', row.value ?? '', values, key => { row.value = key })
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
    const list = !before && step.method === 'GET' ? check('列表响应', step.list, value => { step.list = value }) : null
    const path = input('记录位置', step.responsePath, '留空取根对象，例如 data.records', value => { step.responsePath = value }, 256)
    const owners = box('hd-owners', ...Object.entries(ownerLabels).map(([key, caption]) =>
      label(caption, field(caption, step.owner[key], { user: 'userId', tenant: 'tenantId', id: 'id' }[key],
        value => { step.owner[key] = value }))))
    options.replaceChildren(...fields.map(value => new Option(value, value)))
    const rows = box('hd-outputs')
    const amount = element('small', '')
    const title = before ? '供下一步引用的字段' : '返回给调用方的字段'
    const add = button('＋ 输出字段', () => {
      step.outputs.push({ field: '', alias: '', transform: 'keep' })
      paintRows()
      rows.lastChild.querySelector('input').focus()
    })
    function paintRows() {
      amount.textContent = step.outputs.length + ' / 16'
      add.disabled = step.outputs.length >= 16
      rows.replaceChildren(...step.outputs.map((row, i) => {
        const property = field('响应字段', row.field, 'customer.name', value => { row.field = value })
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
        if (result.response.list && (before || step.method !== 'GET')) throw Error('请提供单条记录。')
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

export function httpDesigner({ root, plan, onChange }) {
  const area = box('hd')
  const steps = box('hd-stack')
  const notice = note('')
  notice.setAttribute('role', 'status')
  const overview = box('hd-row hd-summary')
  let request, before, receiptPath, enabled, mainRefresh
  const fields = new WeakMap()
  function changed(notify = true) {
    const chain = enabled ? [before, request] : [request]
    const names = [...new Set(chain.flatMap(step => step.params.filter(p => p.from === 'input' && p.value).map(p => p.value)))]
    overview.replaceChildren(element('strong', '', '员工填写'), ...(names.length ? names.map(key => element('code', '', key)) : [note('无需额外输入')]))
    if (notify) onChange?.()
  }
  function redraw() {
    const chain = check('先执行一次 GET 查询', enabled, value => {
      enabled = value
      before ??= blank()
      redraw()
      changed()
    })
    const write = request.method !== 'GET'
    chain.hidden = write && !enabled
    steps.replaceChildren(chain, ...(enabled ? [editor(before, true)] : []), editor(request, false))
    if (write) {
      const path = input('回执 GET 路径', receiptPath, '/receipts/{idempotencyKey}', value => { receiptPath = value }, 2048)
      steps.append(box('hd-stack hd-warning', element('strong', '', '写入审批与回执'),
        note('写入需审批。系统注入 Idempotency-Key 和 X-Run-Id，请绑定当前企业和员工，并确保业务系统按幂等键去重。'),
        label('回执 GET 路径', path),
        note('路径中必须有 {idempotencyKey}，还可用 {tenantId}、{userId} 和 {runId}。写入响应及查回的回执顶层需包含原 idempotencyKey、runId 和完成标志 status = completed，业务结果使用相同映射。')))
    }
  }
  function editor(step, first) {
    const panel = box('hd-step hd-stack')
    let active = ['body', 'query', 'path', 'header'].find(key => step.params.some(row => row.in === key)) ?? 'path'
    const method = select('请求方法', step.method, choices(methods), value => {
      step.method = value
      if (value !== 'GET') step.list = false
      redraw()
      changed()
    })
    method.disabled = first
    const path = input(first ? '前置查询路径' : '主请求路径', step.path,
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
      [key, button('', () => { active = key; paint() }, 'hd-tab')]))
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
      rows.replaceChildren(...visible.map(row => parameterRow(row, step, !first && enabled ? before : null, paint,
        () => { step.params.splice(step.params.indexOf(row), 1); paint() })))
    }
    if (!first) mainRefresh = paint
    paint()
    if (!fields.has(step)) fields.set(step, [])
    panel.append(element('strong', 'hd-kicker', first ? '01   前置查询 · 单条' : enabled ? '02   主请求' : '主请求'),
      box('hd-url', method, path), tabs, hint, empty, rows, box('hd-row', add),
      responseEditor(step, fields.get(step), first, () => { if (first) mainRefresh() }))
    return panel
  }
  const docs = importer(({ step, fields: names, warnings }, first) => {
    if (first && (step.method !== 'GET' || step.list || request.method !== 'GET'))
      throw Error('只有 GET 主请求可以添加单条 GET 前置查询。')
    if (!first && enabled && step.method !== 'GET') throw Error('导入写操作前请先关闭前置查询。')
    syncPath(step)
    fields.set(step, names)
    if (first) { before = step; enabled = true }
    else { request = step; receiptPath = '' }
    notice.textContent = ['已导入，请核对身份绑定、归属与输出。', ...warnings].join(' ')
    redraw()
    changed()
  })
  function load(value) {
    const initialized = !!request
    const copy = structuredClone(value ?? { request: blank() })
    request = copy.request
    before = copy.before
    enabled = !!before
    receiptPath = copy.receiptPath ?? ''
    notice.textContent = ''
    redraw()
    changed(initialized)
  }
  function read() {
    const result = { ...(enabled && { before }), request, ...(request.method !== 'GET' && { receiptPath }) }
    validate(result)
    return structuredClone(result)
  }
  // Changes from native controls bubble after each state update. Also account for row add/remove clicks.
  steps.addEventListener('input', event => { if (event.target.tagName === 'INPUT') changed() })
  steps.addEventListener('change', changed)
  steps.addEventListener('click', event => { if (event.target.closest('.hd-remove, .compact')) changed() })
  area.append(docs, notice, steps, overview)
  root.replaceChildren(area)
  load(plan)
  return { read, load }
}
