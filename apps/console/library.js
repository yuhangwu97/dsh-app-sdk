const bytes = value => new TextEncoder().encode(value).length
const kib = size => (size / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' KiB'

export function library({ state, admin, node, button, icon, edit, field, textInput, idInput, inspect }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  if (!admin() || !state.library) return box('panel empty', '请使用本企业管理员账号管理知识库。')
  const { documents } = state.library
  const paused = state.policy.paused
  const total = documents.reduce((sum, d) => sum + bytes(d.markdown), 0)
  const passageList = passages => box('lib-passages', ...passages.map(p =>
    node('article', '', node('code', '', p.id + (p.revision === 'preview' ? '' : ' · v' + p.revision)),
      node('p', '', p.text))))

  function openDocument(doc) {
    const id = idInput(doc)
    const title = textInput(doc?.title)
    title.placeholder = '例如：差旅管理制度'
    id.placeholder = 'travel-policy'
    const body = node('textarea', '')
    body.required = true
    body.placeholder = '# 差旅管理制度\n\n请在出差结束后 30 天内提交报销申请。'
    body.value = doc?.markdown ?? ''
    const count = hint('')
    const picker = node('input', '')
    picker.type = 'file'
    picker.accept = '.md,.markdown,.txt'
    const notice = node('small', 'lib-warning')
    notice.role = 'alert'
    const output = box('lib-preview')
    output.setAttribute('aria-live', 'polite')
    let pendingFile = false
    let change = 0
    function refresh() {
      change++
      output.replaceChildren()
      count.textContent = kib(bytes(body.value)) + ' / 32 KiB'
      notice.textContent = ''
    }
    refresh()
    body.oninput = refresh
    picker.onchange = async () => {
      const file = picker.files[0]
      if (!file) return
      picker.value = ''
      if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > 32768) {
        notice.textContent = '请选择 32 KiB 以内的 UTF-8 Markdown 或 TXT 文件。'
        return
      }
      if (body.value && !window.confirm('用文件内容替换当前编辑框中的正文？')) return
      pendingFile = picker.disabled = body.readOnly = true
      try {
        const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
        if (!content.trim() || content.includes('\0')) throw Error()
        const name = file.name.replace(/\.[^.]+$/, '')
        if (!title.value) title.value = name.slice(0, 100)
        if (!id.value && /^[a-zA-Z0-9_-]{1,64}$/.test(name)) id.value = name
        body.value = content
        refresh()
      } catch {
        notice.textContent = '文件读取失败。请检查编码及正文内容，原正文已保留。'
      } finally {
        pendingFile = picker.disabled = body.readOnly = false
      }
    }
    const scope = node('select', '', new Option('仅指定成员', 'restricted'), new Option('企业全员', 'all'))
    scope.value = doc?.readers === null ? 'all' : 'restricted'
    const selected = new Set(doc?.readers ?? [state.actor])
    const people = box('lib-readers')
    const filter = node('input', '')
    filter.type = 'search'
    filter.placeholder = '查找姓名、部门或成员 ID'
    filter.setAttribute('aria-label', filter.placeholder)
    const selectedLabel = hint('')
    const updateSelection = () => { selectedLabel.textContent = '已选 ' + selected.size + ' 人' }
    updateSelection()
    const entries = state.members.filter(m => m.active || selected.has(m.id)).map(m => {
      const check = node('input', '')
      check.type = 'checkbox'
      check.checked = selected.has(m.id)
      check.onchange = () => {
        if (check.checked) selected.add(m.id)
        else selected.delete(m.id)
        updateSelection()
      }
      const label = node('label', '', check, m.name + ' · ' + m.department + ' · ' + m.id +
        (m.active ? '' : '（已停用，请移除）'))
      people.append(label)
      return label
    })
    filter.oninput = () => {
      const term = filter.value.trim().toLowerCase()
      for (const entry of entries) entry.hidden = !entry.textContent.toLowerCase().includes(term)
    }
    const restrictions = box('lib-acl', box('lib-row', filter, selectedLabel), people)
    scope.onchange = () => { restrictions.hidden = scope.value === 'all' }
    scope.onchange()

    const checkSize = payload => {
      if (!body.value.trim()) throw Error('请填写正文。')
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body.value))
        throw Error('正文包含不支持的控制字符。')
      if (bytes(body.value) > 32768) throw Error('正文超过 32 KiB，请拆分后再保存。')
      if (bytes(JSON.stringify({ ...payload, version: state.version })) > 65536)
        throw Error('请求超过 64 KiB，请拆分正文或缩短成员列表。')
    }
    const preview = button('预览分段', async () => {
      if (pendingFile) return
      const stamp = change
      preview.disabled = true
      output.replaceChildren()
      notice.textContent = ''
      try {
        const payload = { type: 'preview', markdown: body.value }
        checkSize(payload)
        const { passages } = await inspect(payload)
        if (change === stamp) output.replaceChildren(hint('共 ' + passages.length + ' 段 · 保存后生效'), passageList(passages))
      } catch (err) {
        if (change === stamp) notice.textContent = err.message
      } finally { preview.disabled = false }
    }, 'compact')
    edit(doc ? '编辑文档 · v' + doc.revision : '新增文档', [
      box('lib-editor',
        field('从文件导入', picker, '支持 UTF-8 编码的 .md、.markdown 和 .txt，最大 32 KiB。'),
        box('lib-pair', field('文档名称', title), field('文档 ID', id, '字母、数字、短横线或下划线')),
        field('正文', body, '按空行、标题和代码块分段。每段含标题最多 4000 字，每篇最多 128 段。'),
        box('lib-row', count, preview), notice, output,
        field('允许检索', scope, '本企业管理员可管理所有正文，检索时仍按所选读者授权。'), restrictions),
    ], async () => {
      if (pendingFile) throw Error('请等待文件读取完成。')
      if (!doc && documents.some(d => d.id === id.value)) throw Error('文档 ID 已存在。请使用编辑更新正文。')
      if (!title.value.trim()) throw Error('请填写文档名称。')
      const readers = scope.value === 'all' ? null : [...selected]
      if (readers && !readers.length) throw Error('请至少勾选一名读者。')
      const active = new Set(state.members.filter(m => m.active).map(m => m.id))
      if (readers?.some(reader => !active.has(reader))) throw Error('请先移除已停用的成员。')
      const payload = { type: 'saveDocument', id: id.value, title: title.value.trim(),
        expectedRevision: doc?.revision ?? null, markdown: body.value, readers }
      checkSize(payload)
      if (total - bytes(doc?.markdown ?? '') + bytes(body.value) > 262144)
        throw Error('本企业正文总量将超过 256 KiB，请精简正文或移除过期资料。')
      // Use the same parser for manual saves and the preview pane.
      const stamp = change
      await inspect({ type: 'preview', markdown: payload.markdown })
      if (pendingFile || stamp !== change || id.value !== payload.id || title.value.trim() !== payload.title ||
        JSON.stringify(scope.value === 'all' ? null : [...selected]) !== JSON.stringify(payload.readers))
        throw Error('文档已修改，请再次确认后保存。')
      return payload
    }, '保存文档')
  }

  const add = button('新增文档', () => openDocument(), 'primary', 'plus')
  add.disabled = paused || documents.length >= 32
  const search = node('input', '')
  search.type = 'search'
  search.placeholder = '查找文档名称或 ID'
  search.setAttribute('aria-label', search.placeholder)
  const list = box('lib-documents')
  function draw() {
    const term = search.value.trim().toLowerCase()
    const matches = documents.filter(doc => (doc.title + ' ' + doc.id).toLowerCase().includes(term))
    list.replaceChildren()
    if (!matches.length) {
      list.append(box('lib-blank', icon('library'), documents.length ? '没有符合条件的文档' : '还没有文档',
        hint(documents.length ? '请尝试其他名称或 ID。' : '点击「新增文档」导入文件或粘贴正文。')))
      return
    }
    for (const doc of matches) {
      const modify = button('编辑', () => openDocument(doc), 'compact')
      const remove = button('移除', () => edit('移除文档', [
        box('detail', node('strong', '', doc.title), node('code', '', doc.id + ' · v' + doc.revision)),
        node('p', '', '移除后，本企业所有应用都无法再检索该文档。此操作无法撤销。'),
      ], () => ({ type: 'removeDocument', id: doc.id, expectedRevision: doc.revision }), '确认移除'), 'plain')
      modify.disabled = paused
      list.append(box('lib-row lib-item',
        box('', node('strong', '', doc.title), node('code', '', doc.id + ' · v' + doc.revision),
          hint([doc.chunks + ' 段', doc.readers ? doc.readers.length + ' 名读者' : '企业全员',
            new Date(doc.updatedAt).toLocaleString('zh-CN', { hour12: false })].join(' · '))),
        box('lib-actions', modify, remove)))
    }
  }
  search.oninput = draw
  draw()

  const query = node('input', '')
  query.required = true
  query.maxLength = 600
  query.placeholder = '例如：差旅报销'
  query.setAttribute('aria-label', '检索词')
  const lookup = node('button', 'primary', '检索')
  lookup.disabled = paused || !documents.length
  const results = box('lib-debug')
  results.setAttribute('aria-live', 'polite')
  const explanation = paused ? '企业暂停期间仅可移除文档。' : '输入关键词，查看前 3 条命中及来源版本。'
  const reset = () => results.replaceChildren(box('lib-blank', icon('library'), explanation))
  reset()
  const form = node('form', 'lib-row', query, lookup)
  query.oninput = reset
  form.onsubmit = async event => {
    event.preventDefault()
    if (lookup.disabled || !query.value.trim()) return
    lookup.disabled = true
    const value = query.value
    results.replaceChildren(hint('检索中…'))
    try {
      const { passages } = await inspect({ type: 'search', query: value })
      if (query.value !== value) return
      results.replaceChildren(passages.length
        ? passageList(passages)
        : box('lib-blank', '未命中可读段落', hint('请检查关键词、正文和读者范围。')))
    } catch (err) {
      if (query.value === value) results.replaceChildren(node('p', 'lib-warning', err.message))
    } finally { lookup.disabled = false }
  }
  const link = node('a', 'link', '进入 Agent 编排', icon('next'))
  link.href = '#designer'
  return box('library',
    node('section', 'panel lib-panel',
      box('lib-row', box('', node('h2', '', '企业文档'), hint(documents.length + ' / 32 篇 · ' + kib(total) + ' / 256 KiB')), add),
      search, list),
    node('section', 'panel lib-panel',
      box('lib-row', node('h2', '', '检索调试'), node('code', '', state.actor)),
      hint('按当前管理员的读者范围检索已保存版本，不调用模型。'), form, results,
      box('lib-guide', '在画布的检索节点中选择「企业知识库」，保存并发布后供获准成员使用。', link)))
}
