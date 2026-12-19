const protocols = new Map([
  ['deepseek', 'DeepSeek'], ['anthropic', 'Anthropic'], ['gemini', 'Gemini'],
  ['zhipu', '智谱'], ['openai', 'OpenAI 兼容'],
])
const probeFailureHints = new Map([
  ['MODEL_UNAVAILABLE', '请检查供应商密钥、模型权限与端点。'],
  ['MODEL_LIMIT', '请检查上游的额度、速率与并发限制。'],
  ['ABORTED', '请先按原请求 ID 核对账单与用量。'],
  ['MISSING_RECEIPT', '请先按原请求 ID 核对账单与用量。'],
  ['INVALID_OUTPUT', '请检查响应模型与供应商协议。'],
])
const idPattern = '[a-zA-Z0-9_\\-]{1,64}'
const modelPattern = '[!-~]{1,100}'
const geminiPattern = '[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,99}'

// A refresh replaces the Console view. Keep non-secret receipts in memory while this panel is mounted.
let currentView

export function modelCatalog({ state, manageModel, refresh, node, button, field, flash, icon }) {
  const box = (cls, ...items) => node('div', cls, ...items)
  const hint = text => node('small', '', text)
  const heading = box('mc-heading', box('mc-mark', icon('costs')), node('h2', '', '供应商与模型管理'))
  const root = node('section', 'panel model-catalog', heading)
  const catalog = state.modelCatalog
  if (catalog === undefined) {
    root.append(node('p', 'mc-note', '模型目录尚未启用。请联系服务管理员在企业 Studio 服务端启用模型目录。'))
    return root
  }

  const { vendors, routes, openAIBaseURLs } = catalog
  const { tenant, actor } = state
  const paused = state.policy.paused
  const previous = currentView
  const view = previous && !previous.root.isConnected && previous.tenant === tenant && previous.actor === actor
    ? previous : { tenant, actor, pending: false }
  view.root = root
  currentView = view
  let disposeDialog
  const observer = new MutationObserver(() => { if (!root.isConnected) unmount() })
  function unmount() {
    observer.disconnect()
    disposeDialog?.()
    if (currentView === view && view.root === root) currentView = undefined
  }
  queueMicrotask(() => {
    if (root.isConnected) observer.observe(root.ownerDocument, { childList: true, subtree: true })
    else unmount()
  })

  const receiptBox = box('mc-receipts')
  receiptBox.role = 'status'
  view.drawReceipt = () => {
    const { probe, rotation } = view
    const facts = []
    if (probe?.code) facts.push('结果码 ' + probe.code)
    if (probe?.latencyMs != null) facts.push('耗时 ' + probe.latencyMs + ' ms')
    if (probe?.usage) facts.push('Token · 输入 ' + probe.usage.inputTokens + ' / 输出 ' +
      probe.usage.outputTokens + ' / 合计 ' + probe.usage.totalTokens)
    if (probe?.requestId) facts.push('请求 ID ' + probe.requestId)
    if (probe?.app) facts.push('应用 ' + probe.app)
    receiptBox.replaceChildren(
      ...[probe && box('mc-note' + (probe.ok ? ' mc-success' : ''),
        node('strong', '', probe.label + ' · ' + probe.id),
        hint('配置版本 ' + probe.version + (facts.length ? ' · ' + facts.join(' · ') : '')),
        probe.guidance ? hint(probe.guidance) : undefined),
      rotation && box('mc-note mc-success', rotation)].filter(Boolean))
    receiptBox.hidden = !probe && !rotation
  }
  root.append(receiptBox)
  view.drawReceipt()
  if (paused) root.append(box('mc-note', '企业业务已暂停，恢复后可管理供应商、模型和发起探测。'))

  const vendorById = new Map(vendors.map(vendor => [vendor.id, vendor]))
  const endpointRevoked = vendor => vendor?.protocol === 'openai' && !openAIBaseURLs.includes(vendor.baseURL)
  const managedIds = new Set(routes.map(route => route.id))
  const staticRoutes = (state.models?.providers ?? []).filter(route => !managedIds.has(route.id))
  const routeIds = new Set([...managedIds, ...staticRoutes.map(route => route.id)])
  const controls = []
  function action(label, handler, cls = 'compact', symbol, unavailable = false) {
    const control = button(label, () => {
      if (!paused && !view.pending && !unavailable) handler()
    }, cls, symbol)
    controls.push([control, unavailable])
    return control
  }
  view.syncActions = () => {
    for (const [control, unavailable] of controls) control.disabled = paused || view.pending || unavailable
  }

  function input(value = '', options = {}) {
    const element = node('input', '')
    Object.assign(element, { type: 'text', value, required: true }, options)
    return element
  }

  function select(choices, value) {
    const element = node('select', '')
    for (const [key, label, disabled = false] of choices) {
      const option = node('option', '', label)
      option.value = key
      option.disabled = disabled
      element.append(option)
    }
    element.value = value
    element.required = true
    return element
  }

  const nameInput = value => input(value, { maxLength: 100 })
  const keyInput = () => input('', { type: 'password', autocomplete: 'new-password', pattern: '[!-~]{1,4096}', maxLength: 4096 })
  function readName(element) {
    const name = element.value.trim()
    if (!name || /\p{C}/u.test(name)) throw Error('请输入有效的名称。')
    return name
  }

  function open({ title, fields, command, label = '保存', success, danger = false, key, probeId, rotation }) {
    if (disposeDialog || paused || view.pending || !root.isConnected) return
    const dialog = node('dialog', 'mc-dialog')
    dialog.setAttribute('aria-label', title)
    const clearKey = () => { if (key) key.value = '' }
    function dispose() {
      clearKey()
      dialog.onclose = null
      if (dialog.open) dialog.close()
      dialog.remove()
      window.removeEventListener('pagehide', dispose)
      disposeDialog = undefined
    }
    disposeDialog = dispose
    dialog.onclose = dispose
    dialog.oncancel = event => {
      event.preventDefault()
      if (!view.pending) dispose()
    }
    const cancel = button('取消', dispose)
    const submit = node('button', danger ? 'primary mc-danger' : 'primary', label)
    submit.type = 'submit'
    const error = node('p', 'mc-form-error')
    error.role = 'alert'
    const form = node('form', 'sheet', node('h2', '', title), ...fields, error,
      box('actions', cancel, submit))
    form.method = 'dialog'
    form.autocomplete = 'off'
    form.noValidate = true

    function send() {
      let payload
      try {
        const invalid = form.querySelector('input:invalid, select:invalid, textarea:invalid')
        if (invalid) {
          const advanced = invalid.closest('details')
          if (advanced) advanced.open = true
          invalid.reportValidity()
          return
        }
        payload = command()
      } finally { clearKey() }
      view.pending = submit.disabled = cancel.disabled = true
      submit.textContent = '正在提交…'
      view.syncActions()
      return manageModel(payload)
    }

    form.onsubmit = async event => {
      event.preventDefault()
      if (view.pending || paused || !dialog.isConnected) { clearKey(); return }
      error.textContent = ''
      try {
        let result
        try {
          const request = send()
          if (!request) return
          result = await request
        } catch (failure) {
          if (dialog.isConnected) {
            error.textContent = key && view.pending
              ? '未取得密钥操作的成功回执，请先刷新核对供应商及密钥版本。'
              : failure instanceof Error ? failure.message : '操作未完成，请刷新核对目录。'
            submit.disabled = cancel.disabled = false
            submit.textContent = label
          }
          return
        }
        dispose()
        const visible = () => currentView === view && view.root.isConnected
        const probe = result.probe
        const probeLabel = probe ? (probe.ok ? '模型探测成功' : '模型探测失败') : '探测未返回结果'
        const message = (probeId ? probeLabel : success) + ' · 配置版本 ' + result.version
        if (visible()) {
          if (probeId) {
            view.probe = {
              id: probeId, label: probeLabel, version: result.version, ok: probe?.ok, code: probe?.code,
              guidance: probe?.ok ? undefined : (probeFailureHints.get(probe ? probe.code : 'MISSING_RECEIPT') ??
                '请查看审计记录与用量。'),
              latencyMs: probe?.latencyMs, requestId: probe?.requestId, app: probe?.app,
              usage: probe?.usage && {
                inputTokens: probe.usage.inputTokens, outputTokens: probe.usage.outputTokens, totalTokens: probe.usage.totalTokens,
              },
            }
          } else {
            view.probe = undefined
            view.rotation = rotation
          }
          view.drawReceipt()
        }
        const before = view.root
        let updated = false
        try {
          await refresh()
          updated = view.root !== before
        } catch { /* The command already completed. Report the refresh separately. */ }
        if (visible()) flash(message + (rotation ? '。' + rotation : '') +
          (updated ? '' : '。请手动刷新目录。'), !updated || !!probeId && !probe?.ok)
      } finally {
        view.pending = false
        view.syncActions()
      }
    }
    dialog.append(form)
    root.append(dialog)
    window.addEventListener('pagehide', dispose)
    dialog.showModal()
  }

  function createVendor() {
    const id = input('', { maxLength: 64, pattern: idPattern })
    const name = nameInput()
    const protocol = select([...protocols].map(([key, label]) => key === 'openai' && !openAIBaseURLs.length
      ? [key, label + '（待配置端点）', true] : [key, label]), 'deepseek')
    const endpoint = select([['', '请选择允许的端点'], ...openAIBaseURLs.map(url => [url, url])], '')
    const endpointField = field('基础端点（Base URL）', endpoint)
    function showEndpoint() { endpointField.hidden = endpoint.disabled = protocol.value !== 'openai' }
    protocol.onchange = showEndpoint
    showEndpoint()
    const key = keyInput()
    open({ title: '添加供应商', label: '添加供应商', success: '供应商已添加', key,
      fields: [field('供应商 ID', id, '1 至 64 位字母、数字、下划线或短横线。'),
        field('供应商名称', name), field('协议', protocol), endpointField, field('供应商 API 密钥', key)],
      command: () => {
        if (vendorById.has(id.value)) throw Error('此供应商 ID 已存在，请填写其他 ID。')
        return { type: 'vendorCreate', id: id.value, name: readName(name), protocol: protocol.value,
          ...(protocol.value === 'openai' && { baseURL: endpoint.value }), apiKey: key.value }
      },
    })
  }

  function renameVendor(vendor) {
    const name = nameInput(vendor.name)
    open({ title: '修改供应商名称', success: '供应商名称已更新', fields: [field('供应商名称', name)],
      command: () => ({ type: 'vendorRename', id: vendor.id, name: readName(name) }),
    })
  }

  function rotateVendor(vendor) {
    const key = keyInput()
    open({ title: '轮换供应商密钥', label: '确认轮换', success: '供应商密钥已轮换', key, danger: true,
      rotation: '请先探测新密钥，确认可用后到供应商后台撤销旧密钥。',
      fields: [node('p', 'mc-note', '轮换后，' + vendor.name + ' 的模型调用将使用新密钥。请确认新密钥具有所需权限。'),
        field('新 API 密钥', key)],
      command: () => ({ type: 'vendorRotate', id: vendor.id, apiKey: key.value }),
    })
  }

  function removeVendor(vendor) {
    open({ title: '删除供应商', label: '确认删除', success: '供应商已删除', danger: true,
      fields: [node('p', 'mc-note', '确认删除「' + vendor.name + '」？')],
      command: () => ({ type: 'vendorRemove', id: vendor.id }),
    })
  }

  function editModel(route) {
    const id = input(route?.id, { maxLength: 64, pattern: idPattern, readOnly: !!route })
    const name = nameInput(route?.name)
    const vendor = select([['', '请选择供应商'], ...vendors.map(item => [item.id, item.name + ' · ' + item.id])], route?.vendor ?? '')
    vendor.disabled = !!route
    const model = input(route?.model, { maxLength: 100 })
    const rate = (value, required) => input(value, { type: 'number', min: 0, step: 'any', required })
    const inputRate = rate(route?.rates.inputPerMillion, true)
    const outputRate = rate(route?.rates.outputPerMillion, true)
    const cacheRate = rate(route?.rates.cachedInputPerMillion, false)
    const apps = node('textarea', '')
    apps.value = route?.apps?.join('\n') ?? ''
    const noApps = route?.apps?.length === 0
    const responses = node('textarea', '')
    responses.value = route?.responseModels?.join('\n') ?? ''
    const number = (value, min, max, placeholder) => input(value, { type: 'number', min, max, placeholder, required: false })
    const maxOutput = number(route?.maxOutputTokens, 1, 16000, '默认 2048')
    const timeout = number(route?.timeoutMs, 100, 120000, '默认 30000')
    const concurrent = number(route?.maxConcurrent, 1, 256, '默认 4')
    const token = select([['', '默认（max_completion_tokens）'], ['max_completion_tokens', 'max_completion_tokens'],
      ['max_tokens', 'max_tokens']], route?.tokenField ?? '')
    token.required = false
    const tokenField = field('输出上限参数', token)
    function showProtocolFields() {
      const protocol = vendorById.get(route?.vendor ?? vendor.value)?.protocol
      model.pattern = protocol === 'gemini' ? geminiPattern : modelPattern
      tokenField.hidden = token.disabled = protocol !== 'openai'
    }
    vendor.onchange = showProtocolFields
    showProtocolFields()

    function list(element, max, pattern, label) {
      const values = [...new Set(element.value.split('\n').map(value => value.trim()).filter(Boolean))]
      const valid = new RegExp('^' + pattern + '$')
      if (values.length > max || values.some(value => !valid.test(value))) {
        element.closest('details').open = true
        element.focus()
        throw Error(label + '每行填写一个有效 ID，最多 ' + max + ' 项。')
      }
      return values.length ? values : undefined
    }

    open({ title: route ? '编辑模型路由' : '添加模型路由', label: route ? '保存' : '添加模型',
      success: route ? '模型路由已更新' : '模型路由已添加',
      fields: [box('mc-fields', field('模型路由 ID', id), field('所属供应商', vendor),
        field('模型名称', name), field('上游模型 ID', model)),
      node('fieldset', 'mc-prices', node('legend', '', '费率（元 / 百万 Token）'),
        box('mc-fields', field('输入', inputRate), field('输出', outputRate), field('缓存读取', cacheRate, '留空沿用输入费率'))),
      node('details', 'mc-advanced', node('summary', '', '高级配置'),
        box('mc-fields', field('授权应用 ID', apps, noApps ? '每行一个，留空保留当前无授权状态。' : '每行一个，留空表示允许企业内所有应用。'),
          field('允许的响应模型 ID', responses, '每行一个，留空时使用上游模型 ID。'),
          field('最大输出 Token', maxOutput), field('请求超时（毫秒）', timeout),
          field('最大并发请求', concurrent), tokenField))],
      command: () => {
        if (!route && routeIds.has(id.value)) throw Error('此模型路由 ID 已存在，请填写其他 ID。')
        const appIds = list(apps, 256, idPattern, '授权应用') ?? (noApps ? route.apps : undefined)
        const responseModels = list(responses, 32, modelPattern, '响应模型')
        return {
          type: route ? 'modelUpdate' : 'modelCreate', id: route?.id ?? id.value,
          vendor: route?.vendor ?? vendor.value, name: readName(name), model: model.value,
          rates: { inputPerMillion: inputRate.valueAsNumber, outputPerMillion: outputRate.valueAsNumber,
            ...(cacheRate.value !== '' && { cachedInputPerMillion: cacheRate.valueAsNumber }) },
          ...(appIds && { apps: appIds }), ...(responseModels && { responseModels }),
          ...(maxOutput.value !== '' && { maxOutputTokens: maxOutput.valueAsNumber }),
          ...(timeout.value !== '' && { timeoutMs: timeout.valueAsNumber }),
          ...(concurrent.value !== '' && { maxConcurrent: concurrent.valueAsNumber }),
          ...(!token.disabled && token.value && { tokenField: token.value }),
        }
      },
    })
  }

  function confirmModel(route, probe) {
    const label = probe ? '发起探测' : '确认删除'
    open({ title: probe ? '探测模型' : '删除模型路由', label, danger: !probe, success: '模型路由已删除',
      probeId: probe ? route.id : undefined,
      fields: [node('p', 'mc-note', '「' + route.name + '」 · ' + route.id + '。' + (probe
        ? '探测会向上游发送真实请求，产生用量，供应商可能计费。'
        : '删除后，使用此路由的应用可能无法继续调用。'))],
      command: () => ({ type: probe ? 'modelProbe' : 'modelRemove', id: route.id }),
    })
  }

  const actions = (...items) => box('mc-actions', ...items)
  const identity = (name, id) => box('mc-identity', node('strong', '', name), node('code', '', id))
  const vendorRows = vendors.map(vendor => {
    const hasRoutes = routes.some(route => route.vendor === vendor.id)
    return node('li', 'mc-row', identity(vendor.name, vendor.id),
      hint((protocols.get(vendor.protocol) ?? vendor.protocol) + ' · 密钥版本 ' + vendor.keyVersion),
      vendor.baseURL ? hint(vendor.baseURL) : undefined,
      endpointRevoked(vendor) ? hint('端点授权已收回，请联系服务管理员。') : undefined,
      hasRoutes ? hint('删除供应商前，请先删除关联模型。') : undefined,
      actions(action('改名', () => renameVendor(vendor)), action('轮换密钥', () => rotateVendor(vendor)),
        action('删除', () => removeVendor(vendor), 'compact mc-danger', undefined, hasRoutes)))
  })
  const modelRows = routes.map(route => {
    const vendor = vendorById.get(route.vendor)
    const revoked = endpointRevoked(vendor)
    const disabled = state.models?.disabled?.includes(route.id)
    const isDefault = state.models?.provider === route.id
    const isAssigned = state.models?.overrides?.some(override => override.provider === route.id)
    return node('li', 'mc-row', identity(route.name, route.id),
      hint((vendor?.name ?? route.vendor) + ' · ' + route.model + ' · ' +
        (route.apps === undefined ? '所有应用' : route.apps.length + ' 个授权应用')),
      hint('费率（元 / 百万 Token） · 输入 ' + route.rates.inputPerMillion + ' · 输出 ' + route.rates.outputPerMillion +
        ' · 缓存读取 ' + (route.rates.cachedInputPerMillion ?? route.rates.inputPerMillion)),
      isDefault ? hint('删除前，请先更改企业默认模型。') : undefined,
      isAssigned ? hint('删除前，请先更改引用此模型的应用分配。') : undefined,
      disabled ? hint('模型已停用，恢复后可探测。') : undefined,
      revoked ? hint('供应商端点授权已收回，暂无法探测。') : undefined,
      actions(action('编辑', () => editModel(route)),
        action('探测', () => confirmModel(route, true), 'compact', undefined, disabled || revoked),
        action('删除', () => confirmModel(route, false), 'compact mc-danger', undefined, isDefault || isAssigned)))
  })

  function group(title, create, rows, empty) {
    const list = node('ul', 'mc-list', ...rows)
    if (rows.length > 4) {
      list.classList.add('mc-list-scroll')
      list.tabIndex = 0
      list.setAttribute('aria-label', title)
    }
    return node('section', 'mc-group', box('mc-group-head', node('h3', '', title), create),
      rows.length ? list : node('p', 'mc-empty', empty))
  }
  root.append(box('mc-columns',
    group('供应商', action('添加供应商', createVendor, 'compact', 'plus'), vendorRows, '暂无供应商。'),
    group('模型路由', action('添加模型', () => editModel(), 'compact', 'plus', !vendors.length), modelRows,
      vendors.length ? '暂无目录模型。' : '请先添加供应商。')))

  if (staticRoutes.length) root.append(node('details', 'mc-static',
    node('summary', '', '服务端配置的路由 · ' + staticRoutes.length + ' 条 · 只读'),
    node('ul', 'mc-list', ...staticRoutes.map(route => node('li', 'mc-row', identity(route.name, route.id), hint(route.model))))))
  view.syncActions()
  return root
}
