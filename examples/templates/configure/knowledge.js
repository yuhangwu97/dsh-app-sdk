const resourceId = /^[A-Za-z0-9_-]{1,64}$/
const providerNames = { dify: 'Dify', ragflow: 'RAGFlow' }
const caseNames = { hit: '目标文档命中', denied: '受限用户拒绝', recheck: '证据重查' }
const statusNames = {
  hit: '命中', miss: '未命中目标文档', empty: '未返回片段', allowed: '实际允许访问',
  denied: '权限明确拒绝', rechecked: '证据仍可读取', evidence_mismatch: '证据无法核对',
  binding_changed: '来源绑定已变更', invalid_binding: '来源绑定无效', invalid_input: '输入无效',
  invalid_output: '上游返回无效', upstream_error: '上游请求失败', timeout: '超时', cancelled: '已取消',
}

function validBaseURL(value) {
  if (!/^https:\/\/[^\s\\?#]+$/.test(value) || /\/(?:api\/)?v1\/*$/i.test(value)) return false
  try {
    const { hostname, username, password } = new URL(value)
    return !username && !password && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(hostname) &&
      !hostname.endsWith('.localhost') && !/^[\d.]+$/.test(hostname)
  } catch {
    return false
  }
}

export function knowledgePanel({ root, context, request }) {
  const document = root.ownerDocument

  function element(tag, properties = {}) {
    return Object.assign(document.createElement(tag), properties)
  }

  function field(parent, title, control, properties = {}) {
    const label = element('label', properties)
    label.append(element('span', { textContent: title }), control)
    parent.append(label)
    return control
  }

  const binding = element('p', { className: 'hint' })
  const grid = element('div', { className: 'grid' })
  const name = field(grid, '知识源名称', element('input', { name: 'name', maxLength: 100, required: true }))
  const ref = field(grid, '知识源引用', element('input', { name: 'ref', maxLength: 64, required: true }))
  const provider = field(grid, '知识库平台', element('select', { name: 'provider' }))
  for (const [value, textContent] of Object.entries(providerNames)) provider.append(element('option', { value, textContent }))
  const scope = field(grid, '可读范围', element('select', { name: 'scope' }))
  const documentsOption = element('option', { value: 'documents', textContent: '指定文档' })
  scope.append(element('option', { value: 'dataset', textContent: '整个知识库' }), documentsOption)
  const baseURL = field(grid, '服务地址（HTTPS）', element('input', {
    name: 'baseURL', type: 'url', maxLength: 2048, required: true, placeholder: 'https://knowledge.example.com',
  }))
  const datasetId = field(grid, '知识库 ID', element('input', { name: 'datasetId', maxLength: 256, required: true }))
  const apiKey = field(grid, 'API 密钥', element('input', {
    name: 'apiKey', type: 'password', autocomplete: 'new-password', maxLength: 8192, required: true,
  }))
  const revision = field(grid, '配置版本', element('input', {
    name: 'revision', type: 'number', min: '1', step: '1', value: '1', required: true,
  }))
  const timeout = field(grid, '单次上游请求超时（毫秒，可选）', element('input', {
    name: 'timeoutMs', type: 'number', min: '1', max: '60000', step: '1', placeholder: '10000',
  }))
  const documents = element('textarea', { name: 'documents', rows: 3 })
  const documentField = element('div', { className: 'full' })
  field(documentField, '可读文档 ID（每行一个，最多 100 个）', documents)
  grid.append(documentField)
  const sourceHint = element('p', {
    className: 'hint', textContent: '服务地址填写根地址，可包含反向代理前缀。结尾省略 /v1 或 /api/v1。',
  })

  const caseGrid = element('div', { className: 'grid' })
  const restrictedUser = field(caseGrid, '受限用户 ID', element('input', { name: 'restrictedUser', maxLength: 64 }))
  const target = field(caseGrid, '目标原始文档 ID', element('input', { name: 'documentId', maxLength: 512 }))
  const query = field(caseGrid, '核验查询', element('textarea', { name: 'query', rows: 2, maxLength: 16384 }), { className: 'full' })
  const verify = element('button', { type: 'button', className: 'secondary', textContent: '核验知识库' })
  const reportArea = element('div', { className: 'notice', hidden: true })
  reportArea.setAttribute('role', 'status')
  root.append(binding, grid, sourceHint, element('h3', { textContent: '只读核验（可选）' }),
    element('p', {
      className: 'hint', textContent: '用当前用户核验查询是否命中目标文档、能否重查证据，再用受限用户核验是否被明确拒绝。',
    }), caseGrid, verify, reportArea)

  let identity = {}
  let defaultRef = ''
  let generation = 0
  let pending = false

  function clearReport() {
    generation += 1
    reportArea.hidden = true
    reportArea.replaceChildren()
  }

  function showReport(message, tone = '') {
    reportArea.className = tone ? `notice ${tone}` : 'notice'
    reportArea.replaceChildren(element('p', { textContent: message }))
    reportArea.hidden = false
  }

  function updateScope() {
    const supportsDocuments = provider.value === 'ragflow'
    documentsOption.hidden = documentsOption.disabled = !supportsDocuments
    if (!supportsDocuments) scope.value = 'dataset'
    const documentScope = scope.value === 'documents'
    documentField.hidden = documents.disabled = !documentScope
  }

  function refresh() {
    const { app, user, tenant } = context() ?? {}
    if (identity.app !== app || identity.user !== user || identity.tenant !== tenant) {
      const nextRef = typeof app === 'string' && resourceId.test(app) ? `${app.slice(0, 57)}-policy` : ''
      if (!ref.value.trim() || ref.value === defaultRef) ref.value = nextRef
      defaultRef = nextRef
      identity = { app, user, tenant }
      clearReport()
    }
    binding.textContent = `应用：${app || '待配置'}。授权用户：${user || '待配置'}。`
    updateScope()
  }

  function read() {
    refresh()
    const { app, user } = identity
    if (typeof app !== 'string' || !resourceId.test(app) || typeof user !== 'string' || !resourceId.test(user)) {
      throw new Error('请先填写有效的应用 ID 和授权用户 ID。')
    }
    const sourceName = name.value.trim()
    if (!sourceName || sourceName.length > 100 || /[\p{C}]/u.test(sourceName)) throw new Error('请填写有效的知识源名称。')
    const sourceRef = ref.value.trim()
    if (!resourceId.test(sourceRef)) throw new Error('知识源引用须为 1–64 位字母、数字、下划线或连字符。')
    if (!Number.isSafeInteger(revision.valueAsNumber) || revision.valueAsNumber < 1) throw new Error('配置版本须为正整数。')
    if (!validBaseURL(baseURL.value) || baseURL.value.length > 2048) throw new Error('请填写使用 HTTPS 域名的知识库服务根地址。')
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._~-]{0,255}$/.test(datasetId.value)) throw new Error('请填写有效的知识库 ID。')
    if (apiKey.value.length > 8192 || !/^[\x21-\x7e]+$/.test(apiKey.value)) throw new Error('请填写有效的 API 密钥，密钥不能含空白字符。')
    const source = {
      ref: sourceRef, name: sourceName, revision: revision.valueAsNumber, apps: [app],
      provider: provider.value, baseURL: baseURL.value, apiKey: apiKey.value, datasetId: datasetId.value,
    }
    if (timeout.validity.badInput || (timeout.value && !timeout.validity.valid)) throw new Error('上游请求超时须为 1–60000 毫秒的整数。')
    if (timeout.value) source.timeoutMs = timeout.valueAsNumber
    if (scope.value === 'dataset') return { ...source, scope: 'dataset', readers: [user] }

    const readable = documents.value.split('\n').map(line => line.trim()).filter(Boolean)
    if (!readable.length || readable.length > 100 || readable.some(id => id.length > 512 || /\p{C}/u.test(id))) {
      throw new Error('请填写 1–100 个有效的可读文档 ID，每行一个，每项最多 512 字符。')
    }
    if (new Set(readable).size !== readable.length) throw new Error('可读文档 ID 不能重复。')
    return { ...source, scope: 'documents', grants: [{ user, documents: readable }] }
  }

  function summary() {
    const range = scope.value === 'documents' ? '指定文档' : '整个知识库'
    return `${providerNames[provider.value] ?? '知识库'} · ${range} · 当前应用与用户`
  }

  function readCases(source) {
    const { app, user, tenant } = identity
    const deniedUser = restrictedUser.value.trim()
    const searchQuery = query.value.trim()
    const expected = target.value.trim()
    if (typeof tenant !== 'string' || !resourceId.test(tenant)) throw new Error('请先填写有效的租户 ID。')
    if (!resourceId.test(deniedUser) || deniedUser === user) throw new Error('请填写与当前授权用户不同的有效受限用户 ID。')
    if (!searchQuery || searchQuery.length > 16384 || /[\0\p{Surrogate}]/u.test(searchQuery)) throw new Error('请填写有效的核验查询。')
    if (source.provider === 'dify' && Array.from(searchQuery).length > 250) throw new Error('Dify 核验查询最多 250 字符。')
    if (!expected || expected.length > 512 || /[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(expected)) {
      throw new Error('请填写有效的目标原始文档 ID。')
    }
    const base = { app, sourceRef: source.ref, query: searchQuery }
    return [
      { ...base, kind: 'hit', user, documentId: expected },
      { ...base, kind: 'denied', user: deniedUser },
      { ...base, kind: 'recheck', user },
    ]
  }

  function renderResult(report) {
    if (report === 'stale' || report?.stale === true || report?.status === 'stale') {
      return showReport('配置已变更，请重新核验。')
    }
    if (report === 'cancelled' || report?.cancelled === true || report?.status === 'cancelled') return showReport('核验已取消。')
    if (report?.status === 'invalid_config') return showReport('服务校验未通过，请检查知识源配置和核验案例。', 'error')
    if (report?.status !== 'checked' || !Array.isArray(report.cases)) return showReport('未收到有效的核验报告。', 'error')

    showReport(report.passed ? '全部核验通过。' : '部分核验未通过。', report.passed ? 'ok' : 'error')
    const list = element('ul')
    for (const row of report.cases) {
      const label = Object.hasOwn(caseNames, row.kind) ? caseNames[row.kind] : '核验案例'
      const status = Object.hasOwn(statusNames, row.status) ? statusNames[row.status] : '状态未知'
      const details = []
      if (Number.isInteger(row.hits) && row.kind === 'hit') details.push(`命中 ${row.hits} 个片段`)
      if (Number.isInteger(row.firstRank)) details.push(`首次命中排名 ${row.firstRank}`)
      if (Number.isInteger(row.evidenceCount) && row.kind === 'recheck') details.push(`核对 ${row.evidenceCount} 个证据片段`)
      if (Number.isInteger(row.elapsedMs)) details.push(`耗时 ${row.elapsedMs} 毫秒`)
      list.append(element('li', { textContent: [label, status, ...details].join(' · ') }))
    }
    reportArea.append(list)
  }

  root.addEventListener('input', clearReport)
  root.addEventListener('change', () => {
    updateScope()
    clearReport()
  })
  verify.addEventListener('click', async () => {
    if (pending) return
    let source, cases
    try {
      source = read()
      cases = readCases(source)
    } catch (error) {
      showReport(error.message, 'error')
      return
    }
    if (!globalThis.confirm('将使用当前配置访问真实知识库，发送核验查询并执行只读检索。确认开始核验？')) {
      showReport('核验已取消。')
      return
    }

    const currentGeneration = generation
    pending = verify.disabled = true
    showReport('正在核验知识库…')
    try {
      const report = await request('knowledge', { source, cases })
      refresh()
      if (currentGeneration === generation) renderResult(report)
    } catch (error) {
      refresh()
      if (currentGeneration === generation) {
        if (error?.name === 'AbortError' || error?.code === 'ABORTED' || error?.code === 'CANCELLED') showReport('核验已取消。')
        else if (error?.code === 'STALE') showReport('配置已变更，请重新核验。')
        else showReport('知识库核验请求失败，请稍后重试。', 'error')
      }
    } finally {
      pending = verify.disabled = false
    }
  })

  refresh()
  return { read, summary, refresh }
}
