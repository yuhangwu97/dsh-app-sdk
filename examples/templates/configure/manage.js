import { describeKnowledgeCheck } from './knowledge.js'

// Keep private values out of labels, error text, history and storage.
export async function managePanel({ root, request, done }) {
  const document = root.ownerDocument
  const el = (tag, text, cls) => {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    if (cls) node.className = cls
    return node
  }
  function field(parent, title, control) {
    const label = el('label', title)
    label.append(control)
    parent.append(label)
    return control
  }
  function option(select, value, text) {
    const node = el('option', text)
    node.value = value
    select.append(node)
  }
  const label = kind => ({ connector: '连接器', knowledge: '知识来源', staging: '测试凭据' })[kind]
  function summary(parent, row) {
    const detail = el('dl')
    if (row.type === 'staging') {
      detail.append(el('dt', '测试服务'), el('dd', row.host + ' · ' + row.auth),
        el('dt', '用途'), el('dd', row.trialWrite ? '创建、查回执与逆序清理' : '仅查询与监测'),
        el('dt', '授权连接器'), el('dd', row.connectors.join('、')))
      parent.append(detail)
      return
    }
    const inputs = { tenant: '登录企业', user: '登录员工', id: '单号', constant: '固定值（隐藏）' }
    const scope = row.scope === 'federated' ? '组合 · ' + row.count + ' 个来源' : row.scope === 'dataset' ? '整库' : row.scope === 'documents'
      ? '指定文档 · ' + row.count + ' 项授权' : row.count + ' 项单号或记录授权'
    for (const [name, text] of [
      ['资源与版本', row.name + ' · ' + row.type + ' · ' + row.revision],
      ['服务主机', row.host], ['操作 ID', row.operationId],
      ['参数来源', row.inputs?.map(input => input.name + ' ← ' + inputs[input.from]).join('、')],
      ['归属核验', row.owner && ['tenant', 'user', 'id'].map(key => inputs[key] + ' ↔ ' + row.owner[key]).join('、')],
      ['输出字段', row.outputs?.map(out => out.field + ' → ' + out.alias).join('、') ?? row.fields?.join('、')],
      ['授权应用', row.apps.join('、')], ['访问范围', scope],
      ['授权员工', row.users.join('、')],
    ]) if (text) detail.append(el('dt', name), el('dd', text))
    parent.append(detail)
  }

  root.replaceChildren(el('p', '正在读取已登记的资源…', 'hint'))
  let data
  try { data = await request('manage', { type: 'list' }) }
  catch {
    root.replaceChildren(el('p', '无法读取资源，请核对本机配置和链接有效期。', 'error'))
    return
  }
  if (!data.items.length) {
    root.replaceChildren(el('p', '尚无可管理或恢复的资源。可先通过接入向导登记连接器或知识来源。', 'notice'))
    return
  }

  const grid = el('div', '', 'grid')
  const resource = field(grid, '选择资源', el('select'))
  const operation = field(grid, '管理操作', el('select'))
  data.items.forEach((item, i) => {
    const info = item.current ?? item.prior
    option(resource, String(i), label(item.kind) + ' · ' + info.name + ' · ' + item.id + (item.current ? '' : '（已移除）'))
  })
  const detail = el('div')
  const editor = el('div')
  const note = el('p', '', 'notice')
  const confirm = el('label', '', 'check')
  const approved = el('input')
  approved.type = 'checkbox'
  const declaration = el('span')
  confirm.append(approved, declaration)
  const message = el('p', '', 'error')
  message.setAttribute('role', 'alert')
  const apply = el('button')
  apply.type = 'button'
  root.replaceChildren(grid, detail, editor, note, confirm, message,
    el('p', data.liveStaging ? '每次只修改所选资源。同名测试凭据轮换和移除在下次读取时生效。新增授权及其他资源变更仍需更新宿主配置。'
      : '每次只修改所选资源。保存时备份当前配置，并关闭向导。部署前原服务仍按原配置运行。', 'hint'), apply)
  const item = () => data.items[resource.selectedIndex]
  const options = {
    update: '更新知识源配置', rotate: '轮换凭据', revoke: '撤销员工授权', remove: '停用并移除', restore: '恢复上一版本',
  }
  let user, credential, editFields = []
  function reset() {
    message.hidden = true
    approved.checked = false
    apply.disabled = true
  }
  function explain() {
    reset()
    const { current, kind, id, changedKey } = item()
    const action = operation.value
    const impact = kind === 'connector' ? '重新部署后，需重新批准该连接器并发布相关应用。'
      : kind === 'staging' ? '更新宿主配置后，检查该别名对应的测试联调和巡检。' : '重新部署后，需核对来源并重新发布相关应用。'
    let instruction = ''
    if (action === 'revoke') {
      instruction = '将撤销 ' + user.value + ' 对此资源的全部读取权限。'
      if (current.users.length === 1) instruction += kind === 'knowledge'
        ? '撤销后不会有任何员工获权，来源及组合关系仍保留。' : '这是最后一名获权员工，资源也会从部署配置移除。'
    }
    if (action === 'remove') instruction = '此资源将从部署配置移除，所有员工失去相关读取权限。上游数据不会删除。'
    if (action === 'restore') instruction = '将恢复上次备份中的此项资源及其授权。' +
      (changedKey ? '将同时恢复备份凭据，请确认该凭据仍可使用。' : '') + '其他资源及应用级授权保持不变。'
    if (action === 'rotate') instruction = current.trialWrite
      ? '请使用同一测试账号的创建与清理凭据，保留查回执和删除本次测试记录的权限。'
      : '请使用权限相同的只读凭据。原凭据需在上游单独停用。'
    if (action === 'remove' && kind === 'staging') instruction = '请先核对所有关联测试记录已清理。移除后使用该别名的联调及巡检将失效。上游令牌需单独停用。'
    if (kind === 'knowledge' && action === 'update') instruction = '更新名称、地址、数据集、超时或组合成员，保留既有应用和员工授权。'
    if (kind === 'knowledge' && action === 'remove') instruction += '若有组合引用它，请先调整组合成员。'
    if (kind === 'knowledge' && action === 'revoke') instruction += data.liveKnowledge
      ? '已启用实时撤权的 Studio 会立即拒绝该员工，不用重新部署或发布。'
      : '部署前旧服务仍使用原授权。若需立即阻止访问，请先在发布中心下线受影响应用。'
    const liveChange = kind === 'staging' && data.liveStaging && action !== 'restore'
    note.textContent = instruction + (kind === 'knowledge' && action === 'revoke' && data.liveKnowledge ? ''
      : liveChange ? '宿主将在下次读取时按新配置执行。已经发出的请求不受影响。'
      : kind === 'knowledge' && action === 'rotate' ? '重新部署后使用新密钥；同等范围的轮换无需重新发布。'
      : kind !== 'staging' && (action === 'remove' || kind !== 'knowledge' && action === 'revoke' && current.users.length === 1)
      ? '重新部署后请处理依赖此资源的应用。' : impact)
    declaration.textContent = '我已核对 ' + id + ' 的授权范围，确认' + options[action]
    apply.textContent = '备份并' + options[action]
  }
  function renderAction() {
    const { current, kind, prior } = item()
    if (credential) credential.value = ''
    user = credential = undefined
    editFields = []
    editor.replaceChildren()
    if (operation.value === 'rotate') {
      credential = field(editor, kind === 'knowledge' ? '新的知识库 API 密钥'
        : current.trialWrite ? '新的创建与清理令牌（不含 Bearer 前缀）' : '新的只读令牌（不含 Bearer 前缀）', el('input'))
      credential.type = 'password'
      credential.autocomplete = 'new-password'
      credential.maxLength = 8192
      credential.oninput = reset
      if (kind === 'knowledge') addKnowledgeChecks(current, item().id, editor, draftChange)
    } else if (operation.value === 'update') {
      function edit(name, label, value, type = 'text') {
        const input = field(editor, label, el(type === 'textarea' ? 'textarea' : 'input'))
        if (type !== 'textarea') input.type = type
        input.value = value
        input.placeholder = value || '留空保留当前值'
        input.oninput = reset
        editFields.push([name, input, value])
      }
      edit('name', '知识源名称', current.name)
      if (current.scope === 'federated') {
        edit('sources', '组合成员引用（每行一个）', current.sources.join('\n'), 'textarea')
      } else {
        edit('baseURL', current.type === 'custom' ? '完整 HTTPS 检索端点' : 'HTTPS 服务根地址', '', 'url')
        edit('datasetId', '数据集 ID', '')
        edit('timeoutMs', '超时（毫秒，清空已有值恢复默认）', current.timeoutMs ?? '', 'number')
      }
      addKnowledgeChecks(current, item().id, editor, draftChange)
    } else if (operation.value === 'revoke') {
      user = field(editor, '撤销该员工的读取权限', el('select'))
      for (const id of current.users) option(user, id, id)
      user.onchange = explain
    } else if (operation.value === 'restore') {
      editor.append(el('h3', '上一版本 · ' + new Date(data.time).toLocaleString('zh-CN')))
      summary(editor, prior)
    }
    explain()
  }
  function addKnowledgeChecks(current, sourceRef, parent = detail, draft) {
    if (!current.users.length) {
      parent.append(el('p', '没有共同授权的员工，无法复测。', 'hint'))
      return
    }
    const fields = el('div', '', 'grid')
    const app = field(fields, '测试应用', el('select'))
    const reader = field(fields, '测试员工', el('select'))
    for (const value of current.apps) option(app, value, value)
    for (const value of current.users) option(reader, value, value)
    const query = field(fields, '发送给知识库的查询', el('textarea'))
    query.maxLength = current.type === 'dify' ? 250 : 16384
    const report = el('p', '', 'notice')
    report.setAttribute('role', 'status')
    const probe = el('button', '检测连接', 'secondary')
    const trial = el('button', '试检索', 'secondary')
    probe.type = trial.type = 'button'
    let generation = 0
    for (const input of [app, reader, query]) input.oninput = () => {
      generation++
      report.textContent = ''
    }
    async function check(kind) {
      if (!query.value.trim()) {
        report.textContent = '请输入一条可发送给上游的查询。'
        return
      }
      const currentGeneration = generation
      probe.disabled = trial.disabled = true
      report.textContent = '正在核验…'
      try {
        const result = await request('knowledge', { sourceRef, ...(draft && { change: draft() }), cases: [{
          kind, sourceRef, app: app.value, user: reader.value, query: query.value.trim(),
          limit: kind === 'probe' ? 1 : 5,
        }] })
        if (generation === currentGeneration) report.textContent = describeKnowledgeCheck(result)
      } catch (error) {
        if (generation === currentGeneration) report.textContent = error.message
      } finally {
        probe.disabled = trial.disabled = false
      }
    }
    probe.onclick = () => check('probe')
    trial.onclick = () => check('trial')
    const actions = el('div', '', 'knowledge-actions')
    actions.append(probe, trial)
    parent.append(el('h3', draft ? '保存前测试新配置' : '复测已保存的知识源'), fields, actions, report)
  }
  function render() {
    const { current, prior, kind, id } = item()
    detail.replaceChildren(el('h3', '当前配置'))
    if (current?.type === 'openapi') detail.append(el('p', '这里管理部署文件。若已在 Studio 在线发布本连接器，请到「连接器市场」更改凭据、权限和版本，部署文件不会覆盖在线配置。', 'notice'))
    if (current) {
      summary(detail, current)
      if (kind === 'knowledge') addKnowledgeChecks(current, id)
    }
    else detail.append(el('p', '此资源已从当前配置移除。', 'hint'))
    detail.append(el('p', prior ? '选择「恢复上一版本」核对上次备份中的权限。'
      : '上次备份中没有可恢复的变更。旧版或不匹配的备份仅供手工核对。', 'hint'))
    operation.replaceChildren()
    if (current) for (const key of kind === 'knowledge' ? (current.scope === 'federated' ? ['update', 'remove']
      : ['update', 'rotate', ...(current.users.length ? ['revoke'] : []), 'remove']) : ['rotate', 'revoke', 'remove']) {
      if (key !== 'revoke' || current.type !== 'staging') option(operation, key, options[key])
    }
    if (prior) option(operation, 'restore', options.restore)
    renderAction()
  }
  resource.onchange = render
  operation.onchange = renderAction
  approved.onchange = () => { apply.disabled = !approved.checked }
  function draftChange() {
    if (credential && !/^[!-~]{1,8192}$/.test(credential.value)) throw new Error('请输入不含空格的有效凭据。')
    const { kind, id } = item()
    const type = operation.value
    const changes = {}
    for (const [name, input, initial] of editFields) {
      const value = input.value.trim()
      if (value === String(initial)) continue
      if (!value && name !== 'timeoutMs') throw new Error('请填写有效的新配置。')
      if (name === 'timeoutMs' && value && (!Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 60000))
        throw new Error('超时须为 1–60000 毫秒的整数。')
      changes[name] = name === 'sources' ? value.split('\n').map(ref => ref.trim()).filter(Boolean)
        : name === 'timeoutMs' ? (value ? Number(value) : null) : value
    }
    if (type === 'update' && !Object.keys(changes).length) throw new Error('请先修改至少一个配置项。')
    return { type, kind, id, ...(type === 'update' && { changes }),
      ...(credential && { credential: credential.value }),
      ...(user && { user: user.value }),
      ...(type === 'restore' && { preview: data.preview }),
    }
  }
  apply.onclick = async () => {
    if (apply.disabled || !approved.checked) return
    let payload
    try { payload = { ...draftChange(), confirmed: true } }
    catch (error) {
      message.textContent = error.message
      message.hidden = false
      return
    }
    const fields = editFields.map(([, input]) => input)
    for (const control of [resource, operation, approved, apply, credential, user, ...fields]) if (control) control.disabled = true
    if (credential) credential.value = ''
    let result
    try {
      result = await request('manage', payload)
      if (!result.saved) throw Error()
    } catch {
      reset()
      message.textContent = '未能确认保存。请检查凭据是否有效且已更换。若配置或备份已变化，请先核对本机文件，再重新打开向导。'
      message.hidden = false
      for (const control of [resource, operation, approved, credential, user, ...fields]) if (control) control.disabled = false
      return
    } finally { delete payload.credential }
    done(result)
  }
  render()
}
