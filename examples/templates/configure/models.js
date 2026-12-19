const identifier = /^[a-zA-Z0-9_-]{1,64}$/
const modelIdentifier = /^[!-~]{1,100}$/
const geminiIdentifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/
const controlCharacter = /\p{C}/u
const protocols = [
  ['deepseek', 'DeepSeek'],
  ['openai', 'OpenAI 兼容'],
  ['zhipu', '智谱'],
  ['anthropic', 'Anthropic'],
  ['gemini', 'Gemini'],
]
const protocolNames = new Map(protocols)

function decimalMicros(value, label) {
  const parts = /^([0-9]{1,16})(?:\.([0-9]{1,6}))?$/.exec(value)
  if (!parts) throw new Error(`${label}须为非负十进制金额，最多六位小数`)
  return BigInt(parts[1]) * 1_000_000n + BigInt((parts[2] ?? '').padEnd(6, '0'))
}

function budgetAmount(value, label) {
  const amount = decimalMicros(value, label)
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label}超出可精确保存的范围`)
  return Number(amount)
}

function tokenRate(value, label) {
  const amount = decimalMicros(value, label)
  const rate = Number(value)
  if (rate > Number.MAX_SAFE_INTEGER || decimalMicros(rate.toFixed(6), label) !== amount)
    throw new Error(`${label}超出可精确保存的范围`)
  return rate
}

function suggestedId(app, routes) {
  const used = new Set(routes.map(route => route.id))
  let suffix = '-route'
  let candidate = app.slice(0, 64 - suffix.length) + suffix
  for (let index = 2; used.has(candidate); index++) {
    suffix = `-route-${index}`
    candidate = app.slice(0, 64 - suffix.length) + suffix
  }
  return candidate
}

export function modelsPanel({ root, context }) {
  const document = root.ownerDocument

  function element(tag, parent, content, className) {
    const node = document.createElement(tag)
    if (content) node.textContent = content
    if (className) node.className = className
    parent.append(node)
    return node
  }

  function field(parent, label, tag = 'input', attributes = {}, className) {
    const wrapper = element('label', parent, label, className)
    return Object.assign(element(tag, wrapper), attributes)
  }

  function setOptions(select, choices, selected) {
    select.replaceChildren()
    for (const [value, label] of choices) {
      const option = element('option', select, label)
      option.value = value
    }
    select.value = selected
  }

  function requiredValue(input, label) {
    if (input.validity.valueMissing || !input.value.trim()) throw new Error(`请填写${label}`)
    return input.value
  }

  function integerValue(input, label, min, max) {
    const digits = requiredValue(input, label)
    const value = Number(digits)
    if (!/^[0-9]+$/.test(digits) || !Number.isInteger(value) || value < min || value > max)
      throw new Error(`${label}须为 ${min} 至 ${max} 的整数`)
    return value
  }

  const mode = field(root, '模型路由', 'select')
  setOptions(mode, [['new', '新增模型路由'], ['existing', '复用已有路由']], 'new')
  const existing = field(root, '已配置路由', 'select')
  const newRoute = element('div', root)
  const routeFields = element('div', newRoute, '', 'grid')
  const protocol = field(routeFields, '供应商协议', 'select')
  setOptions(protocol, protocols, 'deepseek')
  const id = field(routeFields, '路由 ID', 'input', { required: true, maxLength: 64 })
  const name = field(routeFields, '显示名称', 'input', { required: true, maxLength: 100 })
  const model = field(routeFields, '模型 ID', 'input', { required: true, maxLength: 100 })
  const appScope = element('p', routeFields, '', 'hint full')
  const apiKey = field(routeFields, '模型 API Key', 'input', {
    type: 'password', required: true, maxLength: 4096, autocomplete: 'new-password',
  }, 'full')
  const baseURL = field(routeFields, 'HTTPS 服务根地址', 'input', {
    type: 'url', required: true, maxLength: 2048, spellcheck: false,
    placeholder: 'https://models.example.com/v1',
  })
  const tokenField = field(routeFields, '输出 Token 参数', 'select')
  setOptions(tokenField, [
    ['max_completion_tokens', 'max_completion_tokens'],
    ['max_tokens', 'max_tokens'],
  ], 'max_completion_tokens')
  element('p', routeFields, '按供应商合同填写费率，单位为人民币元／百万 Token。', 'hint full')
  const inputRate = field(routeFields, '输入费率', 'input', { inputMode: 'decimal', required: true })
  const outputRate = field(routeFields, '输出费率', 'input', { inputMode: 'decimal', required: true })
  const cacheRate = field(routeFields, '缓存读取费率（可选）', 'input', { inputMode: 'decimal' })

  const advanced = element('details', routeFields, '', 'full')
  element('summary', advanced, '高级路由设置')
  const advancedFields = element('div', advanced, '', 'grid')
  const timeout = field(advancedFields, '请求超时（毫秒）', 'input', {
    type: 'number', min: '100', max: '120000', value: '30000', required: true,
  })
  const outputTokens = field(advancedFields, '单次最大输出 Token', 'input', {
    type: 'number', min: '1', max: '16000', value: '2048', required: true,
  })
  const concurrent = field(advancedFields, '单路由并发上限', 'input', {
    type: 'number', min: '1', max: '256', value: '4', required: true,
  })
  const jsonMode = field(advancedFields, '知识问答 JSON 输出', 'select')
  setOptions(jsonMode, [['auto', '使用协议默认值'], ['on', '开启'], ['off', '关闭']], 'auto')
  const responseModels = field(advancedFields, '允许的返回模型 ID（可选，每行一个）',
    'textarea', { rows: 3, maxLength: 3231, spellcheck: false }, 'full')

  const currentBudget = element('div', root)
  element('p', currentBudget, '已配置预算账期，将沿用当前策略。', 'notice')
  const newBudget = element('div', root)
  const budgetLabel = element('label', newBudget, '', 'check')
  const budgetEnabled = element('input', budgetLabel)
  budgetEnabled.type = 'checkbox'
  element('span', budgetLabel, '启用预算')
  const budgetSettings = element('div', newBudget)
  const budgetFields = element('div', budgetSettings, '', 'grid')
  element('p', budgetFields, '金额单位为人民币元，最多六位小数，例如 0.000001。', 'hint full')
  const today = new Date()
  const period = field(budgetFields, '预算账期', 'input', {
    value: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`,
    required: true, maxLength: 160,
  })
  const ceiling = field(budgetFields, '账期总额', 'input', { inputMode: 'decimal', required: true })
  const reserve = field(budgetFields, '单次调用预占金额', 'input', { inputMode: 'decimal', required: true })
  const appLimit = field(budgetFields, '当前应用限额（可选）', 'input', { inputMode: 'decimal' })

  let automaticId = true
  let modeChosen = false
  let previousChoices = ''

  function refresh() {
    const state = context()
    const { app, routes, hasBudget } = state
    const validApp = typeof app === 'string' && identifier.test(app)
    const eligible = validApp ? routes.filter(route =>
      route.apps === undefined || (Array.isArray(route.apps) && route.apps.includes(app)),
    ) : []
    const choices = eligible.map(route => [route.id, `${route.name} · ${route.model}`])
    const choiceSignature = JSON.stringify(choices)
    if (choiceSignature !== previousChoices) {
      const selected = eligible.some(route => route.id === existing.value) ? existing.value
        : !existing.value && choices.length === 1 ? choices[0][0] : ''
      const placeholder = eligible.length ? '请选择已有路由' : '当前应用没有可复用路由'
      setOptions(existing, [['', placeholder], ...choices], selected)
      previousChoices = choiceSignature
    }
    mode.options[1].disabled = !eligible.length
    if (!modeChosen) mode.value = eligible.length ? 'existing' : 'new'
    const reuse = mode.value === 'existing'
    existing.parentElement.hidden = !reuse
    existing.disabled = !reuse
    existing.required = reuse
    newRoute.hidden = reuse
    appScope.textContent = validApp ? `路由仅授权给当前应用 ${app}。` : '请先设置应用 ID。'
    if (automaticId) id.value = validApp ? suggestedId(app, routes) : ''

    const openai = protocol.value === 'openai'
    const native = protocol.value === 'anthropic' || protocol.value === 'gemini'
    baseURL.parentElement.hidden = !openai
    tokenField.parentElement.hidden = !openai
    jsonMode.parentElement.hidden = native
    for (const input of [protocol, id, name, model, apiKey, inputRate, outputRate, cacheRate,
      timeout, outputTokens, concurrent, responseModels]) input.disabled = reuse
    baseURL.disabled = tokenField.disabled = reuse || !openai
    jsonMode.disabled = reuse || native

    currentBudget.hidden = !hasBudget
    newBudget.hidden = hasBudget || reuse
    budgetEnabled.disabled = newBudget.hidden
    budgetSettings.hidden = newBudget.hidden || !budgetEnabled.checked
    for (const input of [period, ceiling, reserve, appLimit]) input.disabled = budgetSettings.hidden
    return { ...state, validApp, eligible }
  }

  function read() {
    const { app, routes, hasBudget, validApp, eligible } = refresh()
    if (!validApp) throw new Error('请先填写有效的应用 ID')
    if (mode.value === 'existing') {
      if (!eligible.some(route => route.id === existing.value))
        throw new Error('请选择当前应用可用的已有模型路由')
      return { existingRoute: existing.value }
    }
    if (routes.length >= 32) throw new Error('已有 32 条模型路由，请选择可复用的路由')
    const routeId = requiredValue(id, '路由 ID')
    if (!identifier.test(routeId)) throw new Error('路由 ID 须为 1 至 64 位字母、数字、短横线或下划线')
    if (routes.some(route => route.id === routeId)) throw new Error('路由 ID 已存在，请填写其他 ID')
    const displayName = requiredValue(name, '显示名称').trim()
    if (displayName.length > 100 || controlCharacter.test(displayName)) throw new Error('请填写有效的显示名称')
    const modelId = requiredValue(model, '模型 ID')
    const selectedProtocol = protocol.value
    if (!protocolNames.has(selectedProtocol)) throw new Error('请选择供应商协议')
    const acceptedId = selectedProtocol === 'gemini' ? geminiIdentifier : modelIdentifier
    if (!acceptedId.test(modelId)) throw new Error(selectedProtocol === 'gemini'
      ? 'Gemini 模型 ID 须以字母或数字开头，最多 100 字符，允许点、短横线和下划线'
      : '模型 ID 须为 1 至 100 个无空格的可见 ASCII 字符')
    const password = requiredValue(apiKey, '模型 API Key')
    if (!/^[!-~]{1,4096}$/.test(password))
      throw new Error('模型 API Key 须为 1 至 4096 个无空格的可见 ASCII 字符')

    const route = {
      id: routeId, name: displayName, model: modelId, protocol: selectedProtocol, apps: [app], apiKey: password,
      rates: {
        inputPerMillion: tokenRate(requiredValue(inputRate, '输入费率'), '输入费率'),
        outputPerMillion: tokenRate(requiredValue(outputRate, '输出费率'), '输出费率'),
      },
      timeoutMs: integerValue(timeout, '请求超时', 100, 120000),
      maxOutputTokens: integerValue(outputTokens, '单次最大输出 Token', 1, 16000),
      maxConcurrent: integerValue(concurrent, '单路由并发上限', 1, 256),
    }
    if (cacheRate.value !== '') route.rates.cachedInputPerMillion = tokenRate(cacheRate.value, '缓存读取费率')
    if (selectedProtocol === 'openai') {
      const value = requiredValue(baseURL, 'HTTPS 服务根地址')
      let url
      try { url = new URL(value) } catch { /* 统一显示字段错误。 */ }
      if (value.length > 2048 || !/^https:\/\/[^/]+/.test(value) ||
          /[?#\\\s]/.test(value) || url?.protocol !== 'https:' || url.username || url.password)
        throw new Error('请填写有效的 HTTPS 服务根地址，地址中不可包含凭据、查询参数或片段')
      if (!['max_completion_tokens', 'max_tokens'].includes(tokenField.value))
        throw new Error('请选择输出 Token 参数')
      route.baseURL = value
      route.tokenField = tokenField.value
    }
    if (selectedProtocol !== 'anthropic' && selectedProtocol !== 'gemini' && jsonMode.value !== 'auto')
      route.knowledgeJsonMode = jsonMode.value === 'on'
    const allowedReplies = responseModels.value.split('\n').filter(value => value.trim())
    if (allowedReplies.length > 32 || allowedReplies.some(value => !modelIdentifier.test(value)))
      throw new Error('返回模型 ID 最多 32 项，每项须为 1 至 100 个无空格的可见 ASCII 字符')
    if (allowedReplies.length) route.responseModels = allowedReplies

    if (hasBudget || !budgetEnabled.checked) return { route }
    const accountingPeriod = requiredValue(period, '预算账期')
    if (accountingPeriod !== accountingPeriod.trim() || accountingPeriod.length > 160 ||
        controlCharacter.test(accountingPeriod)) throw new Error('请填写有效的预算账期')
    const budget = {
      period: accountingPeriod,
      ceiling: budgetAmount(requiredValue(ceiling, '账期总额'), '账期总额'),
      reserve: budgetAmount(requiredValue(reserve, '单次调用预占金额'), '单次调用预占金额'),
    }
    if (budget.reserve === 0) throw new Error('单次调用预占金额须大于零')
    if (appLimit.value !== '') {
      budget.limits = [{ by: 'application', value: app, max: budgetAmount(appLimit.value, '当前应用限额') }]
    }
    return { route, budget }
  }

  function summary() {
    let hasBudget = !currentBudget.hidden
    try { hasBudget = context().hasBudget } catch { /* 沿用上次显示的预算状态。 */ }
    const budgetNote = hasBudget ? '，沿用当前预算策略' : ''
    if (mode.value === 'existing') return `复用已有模型路由${budgetNote}`
    const protocolName = protocolNames.get(protocol.value) ?? '待选协议'
    return `新增 ${protocolName} 模型路由${budgetNote || (budgetEnabled.checked ? '，启用预算' : '')}`
  }

  mode.addEventListener('change', () => {
    modeChosen = true
    refresh()
  })
  id.addEventListener('input', () => {
    automaticId = id.value === ''
  })
  protocol.addEventListener('change', refresh)
  budgetEnabled.addEventListener('change', refresh)
  refresh()
  return { read, summary, refresh }
}
