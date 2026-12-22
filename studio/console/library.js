const bytes = value => new TextEncoder().encode(value).length
const kib = size => (size / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' KiB'

const normalized = s => s.normalize('NFKC').trim().toLowerCase()

function encodeFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1))
    reader.onerror = reader.onabort = () => reject(Error('读取失败，请重新选择文件。'))
    reader.readAsDataURL(file)
  })
}

export function library({ state, admin, node, button, icon, edit, field, textInput, idInput, inspect, parseFile }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  if (!admin() || !state.library) return box('panel empty', '请使用本企业管理员账号管理知识库。')
  const { documents, vectors } = state.library
  const paused = state.policy.paused
  const total = documents.reduce((sum, d) => sum + bytes(d.markdown), 0)
  const passageList = (passages, scores, mode) => box('lib-passages', ...passages.map((p, i) => {
    const row = scores?.[i]
    return node('article', '', node('code', '', p.id + (p.revision === 'preview' ? '' : ' · v' + p.revision)),
      row && box('lib-scores',
        node('span', '', '#' + (i + 1)),
        node('span', '', '匹配 ' + row.matches + ' 词'),
        row.similarity !== null ? node('span', '', '余弦 ' + row.similarity.toFixed(3)) : null,
        mode === 'hybrid' ? node('span', '', 'RRF ' + row.score.toFixed(4)) : null,
        row.originalRank ? node('span', '', '初排 #' + row.originalRank + ' · 重排分 ' + row.rerankScore.toFixed(3)) : null),
      node('p', '', p.text))
  }))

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
    picker.accept = '.md,.markdown,.txt,.pdf,.docx,.xlsx'
    const compare = doc && { id: doc.id, expectedRevision: doc.revision }
    const notice = node('small', 'lib-warning')
    notice.role = 'alert'
    const output = box('lib-preview')
    output.setAttribute('aria-live', 'polite')
    const renderPreview = ({ passages, delta }) => {
      const summary = box('lib-summary', node('strong', '', '共 ' + passages.length + ' 段'),
        delta ? hint('保留 ' + delta.unchanged + ' · 新增 ' + delta.added + ' · 移除 ' + delta.removed) : null)
      output.replaceChildren(summary, hint('保存文档后生效。请核对正文与读者范围。'), passageList(passages))
    }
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
    const confirmation = box('lib-confirm')
    confirmation.setAttribute('aria-live', 'polite')
    picker.onchange = () => {
      const file = picker.files[0]
      if (!file) return
      picker.value = ''
      confirmation.replaceChildren()
      const office = /\.(pdf|docx|xlsx)$/i.test(file.name)
      if (!office && !/\.(md|markdown|txt)$/i.test(file.name)) {
        notice.textContent = '支持 PDF、DOCX、XLSX 和 UTF-8 Markdown 或 TXT 文件。'
        return
      }
      if (!file.size || file.size > (office ? 2 * 1024 * 1024 : 32768)) {
        notice.textContent = '文件不能为空。PDF 与 Office 文件最大 2 MiB，纯文本最大 32 KiB。'
        return
      }
      const name = file.name.replace(/\.[^.]+$/, '')
      const prompt = office ? '将原文件上传到本企业服务端提取正文，仅选择可信文件。' : ''
      const overwrite = body.value ? '新内容会替换当前编辑框的正文。' : ''
      if (!prompt && !overwrite) return readDocument(file, name, office)
      pendingFile = picker.disabled = body.readOnly = preview.disabled = true
      const cancel = button('取消导入', () => {
        confirmation.replaceChildren()
        pendingFile = picker.disabled = body.readOnly = preview.disabled = false
        picker.focus()
      })
      const approve = button(office ? '确认上传并提取' : '确认替换', () => {
        confirmation.replaceChildren()
        return readDocument(file, name, office)
      }, 'primary')
      confirmation.replaceChildren(box('lib-guide', node('strong', '', file.name), prompt + overwrite,
        box('lib-actions', approve, cancel)))
      approve.focus()
    }
    async function readDocument(file, name, office) {
      pendingFile = picker.disabled = body.readOnly = preview.disabled = true
      refresh()
      output.replaceChildren(hint(office ? '正在上传并提取正文…' : '正在读取文件…'))
      try {
        let content, extracted
        if (office) {
          const base64 = await encodeFile(file)
          if (!picker.isConnected || !picker.closest('dialog')?.open) return
          extracted = await parseFile({ type: 'extract', filename: file.name, base64, compare })
          content = extracted.markdown
        } else {
          content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
          if (!content.trim() || content.includes('\0')) throw Error()
        }
        if (!title.value) title.value = name.slice(0, 100)
        if (!id.value) id.value = /^[a-zA-Z0-9_-]{1,64}$/.test(name) ? name : 'doc-' + crypto.randomUUID()
        body.value = content
        refresh()
        confirmation.replaceChildren(hint('已导入 ' + file.name + ' 的正文，保存后生效。'))
        if (extracted) renderPreview(extracted)
        if (!doc && documents.some(d => d.id === id.value || normalized(d.title) === normalized(title.value)))
          notice.textContent = '存在同名文档或相同 ID。请从原文档的「编辑」入口更新，或使用新名称和 ID。'
      } catch (error) {
        output.replaceChildren()
        notice.textContent = (office ? error.message : '文件读取失败，请检查 UTF-8 编码及内容。') + ' 原正文已保留。'
      } finally {
        pendingFile = picker.disabled = body.readOnly = preview.disabled = false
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
        const payload = { type: 'preview', markdown: body.value, compare }
        checkSize(payload)
        const result = await inspect(payload)
        if (change === stamp) renderPreview(result)
      } catch (err) {
        if (change === stamp) notice.textContent = err.message
      } finally { preview.disabled = false }
    }, 'compact')
    edit(doc ? '编辑文档 · v' + doc.revision : '新增文档', [
      box('lib-editor',
        field('从文件导入', picker, '可信 PDF、DOCX、XLSX 文件上传至企业服务端提取，最大 2 MiB。UTF-8 Markdown 和 TXT 在本机读取。正文上限 32 KiB。'),
        confirmation,
        box('lib-pair', field('文档名称', title), field('文档 ID', id, '字母、数字、短横线或下划线')),
        field('正文', body, '按空行、标题和代码块分段。每段含标题最多 4000 字，每篇最多 128 段。'),
        box('lib-row', count, preview), notice, output,
        field('允许检索', scope, '本企业管理员可管理所有正文，检索时仍按所选读者授权。'), restrictions),
    ], async () => {
      if (pendingFile) throw Error('请等待文件读取完成。')
      if (!doc && documents.some(d => d.id === id.value)) throw Error('文档 ID 已存在。请使用编辑更新正文。')
      if (!title.value.trim()) throw Error('请填写文档名称。')
      if ((!doc || normalized(title.value) !== normalized(doc.title)) &&
          documents.some(d => d.id !== doc?.id && normalized(d.title) === normalized(title.value)))
        throw Error('文档名称已存在，请修改名称或从原文档的「编辑」入口更新。')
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
      await inspect({ type: 'preview', markdown: payload.markdown, compare })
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
        hint(documents.length ? '请尝试其他名称或 ID。' : '通过「新增文档」导入 PDF、DOCX、XLSX、Markdown、TXT，或粘贴正文。')))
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
  const labels = { keyword: '关键词', vector: '向量', hybrid: '混合' }
  const remote = vectors.provider === 'openai'
  let mode = remote ? 'keyword' : vectors.mode
  let change = 0
  const rerank = node('input')
  rerank.type = 'checkbox'
  rerank.checked = !!vectors.rerank
  rerank.disabled = paused
  const ordering = node('label', 'lib-order', rerank, box('', node('strong', '', '本地重排序'),
    hint('从初排前 20 段中，按原排名、匹配覆盖率与完整短语命中重新排序。')))
  const modes = box('lib-modes')
  modes.setAttribute('role', 'group')
  modes.setAttribute('aria-label', '调试检索方式')
  const about = box('lib-about')
  const explanation = paused ? '企业暂停期间仅可移除文档。'
    : !documents.length ? '保存首篇文档后即可检索。' : '按本人读者权限检索已保存版本，最多显示 3 段。'
  const reset = () => {
    change++
    results.replaceChildren(box('lib-blank', icon('library'), explanation))
  }
  function choose(next) {
    mode = next
    for (const b of modes.children) b.setAttribute('aria-pressed', String(b.value === mode))
    about.replaceChildren(hint({
      keyword: '按匹配词数排序。适合条款编号、产品名等明确用词。',
      vector: '按余弦相似度排序，仅显示达到阈值的段落。',
      hybrid: '分别按关键词和向量排序，再用倒数排名融合（RRF）合并结果。',
    }[mode]))
    if (mode !== 'keyword') {
      about.append(node('code', '', vectors.model + ' · ' + vectors.dimensions + ' 维 · 阈值 ' + vectors.minSimilarity),
        remote ? node('small', 'lib-warning', '查询及未缓存的可读段落将发送至外部向量服务，可能产生费用。')
          : hint('本地词项哈希可离线运行，主要反映用词重合程度，无法理解同义改写。'))
    }
    reset()
  }
  for (const [key, name] of Object.entries(labels)) {
    const selector = button(name, () => { if (mode !== key) choose(key) }, 'compact')
    selector.value = key
    modes.append(selector)
  }
  choose(mode)
  const form = node('form', 'lib-row', query, lookup)
  rerank.onchange = query.oninput = reset
  form.onsubmit = async event => {
    event.preventDefault()
    if (lookup.disabled || !query.value.trim()) return
    if (remote && mode !== 'keyword' &&
        !window.confirm('将查询及未缓存的可读段落发送至已配置的向量服务，可能产生费用。继续检索？')) return
    lookup.disabled = true
    const stamp = change
    results.replaceChildren(hint('检索中…'))
    try {
      const { passages, scores } = await inspect({ type: 'search', query: query.value, mode, rerank: rerank.checked })
      if (change !== stamp) return
      results.replaceChildren(passages.length
        ? passageList(passages, scores, mode)
        : box('lib-blank', '未命中可读段落', hint('请检查读者范围，或更换检索方式与查询词。')))
    } catch (err) {
      if (change === stamp) results.replaceChildren(node('p', 'lib-warning', err.message))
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
      modes, about, ordering, form, results,
      box('lib-guide', node('strong', '', '正式应用 · ' + labels[vectors.mode] + '检索' + (vectors.rerank ? ' · 已启用重排' : '')),
        '在检索节点选择「企业知识库」。画布预览使用关键词，正式应用按服务端设置检索。调试不会更改配置。',
        remote && vectors.mode !== 'keyword'
          ? node('small', 'lib-warning', '已发布应用将调用外部向量服务。请先确认数据授权与费用。') : null,
        link)))
}
