import './jitless.js'
import { evaluate, evaluateTrace, validateWorkspace, search } from './engine.ts'
import sample from './sample.json'
import sampleTrace from './sample-trace.json'

const $ = (id) => document.getElementById(id)
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const paths = {
  book: 'M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3z M12 6v15',
  test: 'M9 5h12 M9 12h12 M9 19h12 M2 5l1.5 1.5L6 3 M2 12l1.5 1.5L6 10 M2 19l1.5 1.5L6 17',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  save: 'M4 3h13l4 4v14H3V3z M7 3v6h9V3 M7 21v-8h10v8',
  open: 'M3 19V4h7l2 3h8v3 M3 19l3-9h16l-3 9z',
  guide: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M9 9a3 3 0 1 1 4 3l-1 1v1 M12 17h.05',
  play: 'M7 4l12 8-12 8z',
  down: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 15v2',
  layers: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5M2 17l10 5 10-5',
  pen: 'M4 16 16 4a3 3 0 0 1 4 4L8 20l-5 1z M14 6l4 4',
  more: 'M5 12h.1 M12 12h.1 M19 12h.1',
  doc: 'M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6M9 16h4',
  trace: 'M3 12h6V5h6M9 12v7h6 M16 2h6v6h-6z M16 16h6v6h-6z',
  add: 'M12 4v16 M4 12h16',
  check: 'M5 12l4 4L19 6',
  warn: 'M12 3 2 21h20z M12 10v4 M12 17h.01',
  close: 'M5 5l14 14 M19 5 5 19',
  back: 'M20 12H4m7-7-7 7 7 7',
  reload: 'M21 11a9 9 0 1 0-2 6 M21 4v7h-7',
}
const icon = (name) =>
  name ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[name] + '"/></svg>' : ''
const btn = (label, act, ico, cls = '', other = '') =>
  '<button type="button" data-act="' +
  act +
  '" class="' +
  cls +
  '" ' +
  other +
  '>' +
  icon(ico) +
  label +
  '</button>'
const option = (value, label, chosen) =>
  '<option value="' +
  escape(value) +
  '" ' +
  (value === chosen ? 'selected' : '') +
  '>' +
  escape(label) +
  '</option>'
const statuses = { pass: '通过', miss: '未命中', unexpected: '误召回', leak: '越权' }
const roles = { customer: '客户', staff: '员工' }
const docTitle = (id) => project.documents.find((item) => item.id === id)?.title ?? '应无结果'
const idOf = (key) => (key ? escape(key) : '')
const mark = (status) =>
  '<span class="mark ' +
  status +
  '">' +
  icon(status === 'pass' ? 'check' : 'warn') +
  statuses[status] +
  '</span>'
const attr = (id) => 'data-id="' + idOf(id) + '"'
let project = validateWorkspace(sample),
  report,
  selected = 'q2',
  view = 'tests',
  filter = false,
  dirty = false,
  demo = true
let traceMode = false,
  searchState = { query: '', role: 'customer' },
  noticeTimer,
  fileAction,
  activeForm
function note(text, error = false) {
  clearTimeout(noticeTimer)
  $('notice').className = error ? 'error show' : 'show'
  $('notice').textContent = text
  noticeTimer = setTimeout(() => ($('notice').className = ''), error ? 6600 : 3200)
}
const roleSelect = (current) =>
  '<select name="role">' +
  Object.entries(roles)
    .map(([v, t]) => option(v, t, current))
    .join('') +
  '</select>'
function draw() {
  $('filebar').innerHTML =
    btn('指南', 'help', 'guide', 'plain') +
    btn('打开项目', 'open', 'open', 'plain') +
    btn('保存项目', 'save', 'save')
  const item = (label, id, ico, count = '') =>
    btn(
      label + '<small>' + count + '</small>',
      id,
      ico,
      'menu ' + (view === id ? 'current' : ''),
      view === id ? 'aria-current="page"' : '',
    )
  $('nav').innerHTML =
    '<div class="meta">当前项目' +
    (dirty ? ' · 未保存' : '') +
    '</div>' +
    btn(escape(project.name) + icon('pen'), 'rename', '', 'name', 'title="修改项目名称"') +
    '<nav>' +
    item('检索验收', 'tests', 'test', project.cases.length) +
    item('知识文档', 'docs', 'book', project.documents.length) +
    item('检索调试', 'search', 'search') +
    '</nav>' +
    '<div class="tools"><div class="meta">项目工具</div>' +
    btn('新建项目', 'new', 'add', 'menu') +
    btn('导入检索日志', 'trace', 'trace', 'menu') +
    btn('载入示例', 'sample', 'reload', 'menu') +
    '</div>' +
    '<div class="private">' +
    icon('lock') +
    '<b>仅在本机处理</b><p>数据不上传。关闭页面前，请保存项目文件。</p><small>Knowledge Check · 0.1.0</small></div>'
  if (view === 'tests') drawTests()
  if (view === 'docs') drawDocs()
  if (view === 'search') drawSearch()
}
function heading(title, subtitle, actions) {
  return (
    '<div class="heading"><div><h1>' +
    title +
    (demo ? '<small>示例项目</small>' : '') +
    '</h1><p>' +
    subtitle +
    '</p></div><div class="actions">' +
    actions +
    '</div></div>'
  )
}
function stats() {
  if (!report || report.total === 0) return ''
  const n = report.total,
    good = report.passed
  const unit = (count, label, cls = '') =>
    '<div class="stat"><span>' +
    label +
    '</span><strong class="' +
    (count ? cls : '') +
    '">' +
    count +
    '</strong></div>'
  return (
    '<div class="summary"><div class="ratio"><div><span>验收通过率</span><strong>' +
    Number(((good / n) * 100).toFixed(1)) +
    '%</strong><small>' +
    good +
    ' / ' +
    n +
    ' 通过</small></div><progress max="' +
    n +
    '" value="' +
    good +
    '" aria-label="通过用例"></progress></div>' +
    unit(report.missed, '未命中', 'amber') +
    unit(report.unexpected, '误召回', 'amber') +
    unit(report.leaks, '越权', 'red') +
    '</div>'
  )
}
function empty(title, body, action = '') {
  return (
    '<div class="empty">' +
    icon('layers') +
    '<h3>' +
    title +
    '</h3><p>' +
    body +
    '</p>' +
    action +
    '</div>'
  )
}
function drawTests() {
  const oldScroll = document.querySelector('.rows')?.scrollTop ?? 0
  const rows = project.cases
    .map((c, i) => ({ ...c, index: i + 1, row: report?.rows[i] }))
    .filter((c) => !filter || (c.row && c.row.status !== 'pass'))
  if (!rows.some((c) => c.id === selected)) selected = rows[0]?.id
  const picked = rows.find((c) => c.id === selected)
  const count = report ? report.total - report.passed : 0
  const enabled = project.cases.length > 0
  const line = traceMode
    ? '外部日志 · 按文档 ID 检查排名与访问权限。'
    : '本地关键词检索 · 检查命中、误召回与越权。'
  $('main').innerHTML =
    heading(
      '检索验收',
      line,
      btn('导出报告', 'report', 'down', '', enabled && report ? '' : 'disabled') +
        btn(
          traceMode ? '切回本地验收' : '运行验收',
          'run',
          'play',
          'primary',
          enabled ? '' : 'disabled',
        ),
    ) +
    stats() +
    '<div class="bar"><div class="switch">' +
    btn('全部问题', '', '', filter ? '' : 'active') +
    btn('需处理 ' + count, 'failed', '', filter ? 'active' : '', count ? '' : 'disabled') +
    '</div><div class="actions">' +
    '<label>Top K <select id="k" aria-label="检查前几个片段" ' +
    (traceMode ? 'disabled' : '') +
    '>' +
    Array.from({ length: 10 }, (_, i) => option(i + 1, i + 1, project.k)).join('') +
    '</select></label>' +
    btn('批量添加', 'batch', 'upload', 'plain') +
    btn('添加问题', 'addcase', 'add', 'accent') +
    '</div></div>' +
    (picked
      ? '<div class="work"><div class="rows"><div class="thead"><span>验收问题</span><span>身份</span><span>结果</span></div>' +
        rows
          .map((c) =>
            btn(
              '<span class="question"><small>' +
                String(c.index).padStart(2, '0') +
                '</small>' +
                escape(c.query) +
                '</span><span class="role">' +
                roles[c.role] +
                '</span>' +
                (c.row ? mark(c.row.status) : '待验收'),
              'pick',
              '',
              'row ' + (c.id === selected ? 'selected' : ''),
              attr(c.id) + ' aria-pressed="' + (selected === c.id) + '"',
            ),
          )
          .join('') +
        '</div><section id="detail" tabindex="-1">' +
        detail(picked) +
        '</section></div>'
      : empty(
          '从一条真实问题开始',
          '先添加知识文档，再给每个问题指定身份和预期文档。',
          btn('添加文档', 'adddoc', 'add', 'primary') + btn('添加问题', 'addcase', 'add'),
        )) +
    '<div class="hint">可直接导入其他系统的检索结果，复用同一组问题。' +
    btn('查看日志格式', 'trace', 'trace', 'link') +
    '</div>'

  const list = document.querySelector('.rows')
  const active = list?.querySelector('.selected')
  if (active) {
    // Keep the selected case visible after redraws, including long imported suites.
    list.scrollTop = oldScroll
    const top = active.offsetTop - list.querySelector('.thead').offsetHeight
    const bottom = active.offsetTop + active.offsetHeight - list.clientHeight
    list.scrollTop = Math.max(0, Math.min(top, Math.max(list.scrollTop, bottom)))
  }
}
function detail(c) {
  const r = c.row
  const hint = {
    miss: '核对问题用词和文档正文，检查读者权限。修改资料后重新验收。',
    unexpected: '预期不返回资料。请检查命中片段是否与问题相关，或需收紧可见范围。',
    leak: '客户检索到了员工资料。请核查上游权限过滤，并重新导入修正后的结果。',
  }
  const doc = project.documents.find((x) => x.id === c.expected)
  const edit = doc ? btn('编辑文档', 'editdoc', 'pen', 'link', attr(doc.id)) : ''
  return (
    '<div class="subhead"><b>用例详情</b>' +
    btn('编辑问题', 'editcase', 'pen', 'link', attr(c.id)) +
    '</div><h2>' +
    escape(c.query) +
    '</h2>' +
    '<p class="caption">' +
    roles[c.role] +
    '　·　' +
    escape(c.id) +
    '</p><div class="meta">预期结果</div><div class="subhead"><strong>' +
    escape(docTitle(c.expected)) +
    '</strong>' +
    edit +
    '</div>' +
    (r
      ? '<div class="meta">实际结果' +
        (r.rank ? ' · 第 ' + r.rank + ' 位命中' : '') +
        '</div>' +
        mark(r.status) +
        (hint[r.status]
          ? '<p class="explain">' +
            (traceMode && r.status !== 'leak'
              ? '请核对上游的文档映射、检索排序与权限。'
              : hint[r.status]) +
            '</p>'
          : '') +
        (r.hits.length ? hits(r.hits) : '<p class="caption">未检索到可见片段</p>')
      : '')
  )
}
function hits(items) {
  return items
    .map(
      (h) =>
        '<article><strong>' +
        icon('doc') +
        escape(docTitle(h.id)) +
        '</strong><small>' +
        escape(h.passage) +
        (h.text ? '' : ' · ' + escape(h.id)) +
        '</small>' +
        (h.text ? '<p>' + escape(h.text) + '</p>' : '') +
        '</article>',
    )
    .join('')
}
function drawDocs() {
  $('main').innerHTML =
    heading(
      '知识文档',
      '支持 UTF-8 Markdown 和纯文本。仅正文参与本地检索。',
      btn('导入文件', 'importdoc', 'upload') + btn('新增文档', 'adddoc', 'add', 'primary'),
    ) +
    (project.documents.length
      ? '<div class="doclist">' +
        project.documents
          .map((d) =>
            btn(
              icon('doc') +
                '<span><b>' +
                escape(d.title) +
                '</b><small>' +
                escape(d.id) +
                '　·　' +
                d.markdown.length +
                ' 字符</small></span><span>' +
                (d.access === 'all' ? '客户与员工' : '仅员工') +
                '</span>' +
                icon('pen'),
              'editdoc',
              '',
              'docrow',
              attr(d.id),
            ),
          )
          .join('') +
        '</div>'
      : empty('尚无文档', '导入制度、客服话术或使用手册。新导入的文件默认仅员工可见。'))
}
function drawSearch() {
  $('main').innerHTML =
    heading('检索调试', '用相同的问题切换身份，检查哪些文档可以检索。', '') +
    '<form id="searchform" class="query" autocomplete="off">' +
    roleSelect(searchState.role) +
    '<input name="query" maxlength="200" required aria-label="问题" placeholder="输入客户或员工的常见问题" value="' +
    escape(searchState.query) +
    '"><button class="primary">' +
    icon('search') +
    '检索</button></form>' +
    '<div id="searchresults"></div>'
  $('searchform').elements.role.setAttribute('aria-label', '身份')
  $('searchform').onsubmit = async (e) => {
    e.preventDefault()
    searchState = Object.fromEntries(new FormData(e.currentTarget))
    const out = $('searchresults')
    try {
      const result = await search(project, searchState.query, searchState.role)
      out.innerHTML =
        '<div class="subhead"><b>' +
        roles[searchState.role] +
        '可见 · ' +
        result.length +
        ' 个片段</b>' +
        btn('加入验收', 'fromsearch', 'add', 'accent') +
        '</div>' +
        (result.length
          ? hits(result)
          : empty('本次未命中', '确认用词与文档可见范围，或将问题加入应无结果的验收用例。'))
    } catch (error) {
      out.textContent = error.message
    }
  }
  $('searchform').oninput = () => $('searchresults').replaceChildren()
  if (searchState.query) $('searchform').requestSubmit()
}

const dialog = $('modal'),
  form = $('form')
function modal(title, fields, action, handle, remove) {
  activeForm = handle
  form.innerHTML =
    '<div class="subhead"><h2 id="dialog-title">' +
    title +
    '</h2>' +
    btn('', 'close', 'close', 'plain', 'aria-label="关闭"') +
    '</div>' +
    fields +
    '<p id="error" role="alert"></p><div class="actions">' +
    (remove ? btn('删除', 'delete', '', 'danger') : '') +
    btn(handle ? '取消' : '关闭', 'close', '', 'plain') +
    (handle ? '<button class="primary">' + action + '</button>' : '') +
    '</div>'
  if (remove)
    form.querySelector('[data-act=delete]').onclick = async () => {
      if (!confirm('删除此项？此操作无法撤销。')) return
      try {
        await remove()
        dialog.close()
      } catch (e) {
        $('error').textContent = e.message
      }
    }
  if (!dialog.open) dialog.showModal()
  form.querySelector('input,textarea')?.focus()
}
form.onsubmit = async (e) => {
  e.preventDefault()
  try {
    await activeForm?.(Object.fromEntries(new FormData(form)))
    dialog.close()
  } catch (error) {
    $('error').textContent = error.message
  }
}
function id(prefix, items) {
  let n = items.length + 1
  while (items.some((i) => i.id === prefix + n)) n++
  return prefix + n
}
const field = (label, key, value, max) =>
  '<label>' +
  label +
  '<input required maxlength="' +
  max +
  '" name="' +
  key +
  '" value="' +
  escape(value) +
  '"></label>'
const area = (label, key, value, rows) =>
  '<label>' +
  label +
  '<textarea rows="' +
  rows +
  '" maxlength="' +
  (key === 'batch' ? 56000 : 32000) +
  '" required name="' +
  key +
  '">' +
  escape(value) +
  '</textarea></label>'
const safeChange = () => !dirty || confirm('当前修改尚未保存。放弃并继续？')
async function apply(data, { next = view, reset = false, example = false, pick = selected } = {}) {
  const copy = validateWorkspace(data)
  const results = await evaluate(copy)
  project = copy
  report = results
  demo = example
  dirty = !reset
  traceMode = false
  selected = pick
  view = next
  filter = false
  if (reset) searchState = { role: 'customer', query: '' }
  draw()
}
async function change(key, items, opts) {
  const wasTrace = traceMode
  await apply({ ...project, [key]: items }, opts)
  note(
    wasTrace ? '已更改项目，切回本地检索。外部日志需重新导入。' : '已更新并重新验收，请保存项目。',
  )
}
function editCase(key, seed = {}) {
  const current = project.cases.find((c) => c.id === key)
  const c = current ?? {
    id: id('q', project.cases),
    query: '',
    role: 'customer',
    expected: null,
    ...seed,
  }
  modal(
    current ? '编辑验收问题' : '添加验收问题',
    field('问题', 'query', c.query, 200) +
      '<label>测试身份' +
      roleSelect(c.role) +
      '</label><label>预期结果<select name="expected">' +
      option('', '应无结果', c.expected ?? '') +
      project.documents.map((d) => option(d.id, d.title + ' · ' + d.id, c.expected)).join('') +
      '</select></label><p>判断预期文档是否出现在前 ' +
      project.k +
      ' 个片段中。无答案问题选择「应无结果」。</p>',
    '保存并验收',
    async (values) => {
      const row = { ...c, ...values, expected: values.expected || null }
      await change(
        'cases',
        current ? project.cases.map((x) => (x.id === key ? row : x)) : [...project.cases, row],
        { next: 'tests', pick: c.id },
      )
    },
    current
      ? () =>
          change(
            'cases',
            project.cases.filter((x) => x.id !== key),
          )
      : null,
  )
}
function editDoc(key) {
  const current = project.documents.find((d) => d.id === key)
  const doc = current ?? {
    id: id('doc', project.documents),
    title: '',
    markdown: '',
    access: 'staff',
  }
  modal(
    current ? '编辑知识文档' : '新增知识文档',
    field('文档名称', 'title', doc.title, 120) +
      (current
        ? '<p>文档 ID　' + escape(key) + '</p>'
        : field('文档 ID（用于对接检索日志）', 'id', doc.id, 64)) +
      '<label>可见范围<select name="access">' +
      option('staff', '仅员工', doc.access) +
      option('all', '客户与员工', doc.access) +
      '</select></label>' +
      area('文档正文 · Markdown 或纯文本', 'markdown', doc.markdown, 8) +
      '<p>只对正文进行分段和检索。此处的权限用于本地模拟验收。</p>',
    '保存并验收',
    async (values) => {
      const replacement = { ...doc, ...values }
      await change(
        'documents',
        current
          ? project.documents.map((d) => (d.id === key ? replacement : d))
          : [...project.documents, replacement],
        { next: current ? view : 'docs' },
      )
    },
    current
      ? async () => {
          if (project.cases.some((c) => c.expected === key))
            throw Error('有问题引用此文档，请先修改对应的预期结果。')
          await change(
            'documents',
            project.documents.filter((d) => d.id !== key),
          )
        }
      : null,
  )
}
function batch() {
  modal(
    '批量添加问题',
    '<p>从表格复制三列，用制表符分隔。依次为问题、身份（客户或员工）、文档 ID 或「应无结果」。不含表头。</p>' +
      area('每行一道问题', 'batch', '', 7) +
      '<p>文档 ID 可在「知识文档」查看。整批检查通过后才会添加。</p>',
    '添加并验收',
    async ({ batch }) => {
      const cases = [...project.cases]
      const lines = batch.trim().split(/\r?\n/)
      if (lines.length + cases.length > 200)
        throw Error('每个项目最多 200 条用例，请减少本次添加的问题。')
      for (const [i, line] of lines.entries()) {
        const parts = line.split('\t').map((t) => t.trim())
        const [query, role, expected] = parts
        if (parts.length !== 3 || !['客户', '员工'].includes(role))
          throw Error('第 ' + (i + 1) + ' 行需包含三列，身份为客户或员工。')
        cases.push({
          id: id('q', cases),
          query,
          role: role === '客户' ? 'customer' : 'staff',
          expected: expected === '应无结果' ? null : expected,
        })
      }
      await change('cases', cases, { pick: cases[project.cases.length]?.id })
    },
  )
}
function download(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement('a')
  link.download = name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function exportReport() {
  // Only counters, ordinal positions and fixed enum values enter spreadsheets.
  const lines = ['source,top_k,case_number,role,status,first_rank,returned']
  report.rows.forEach((r, i) =>
    lines.push(
      [
        traceMode ? 'trace' : 'local',
        project.k,
        i + 1,
        project.cases[i].role,
        r.status,
        r.rank ?? '',
        r.hits.length,
      ].join(','),
    ),
  )
  download('knowledge-report.csv', lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8')
  note('已导出 CSV，按原题序号定位。报告不含问题或原文。')
}
function useTrace(trace) {
  if (!project.cases.length) throw Error('请先添加验收问题。')
  const results = evaluateTrace(project, trace)
  report = results
  traceMode = true
  filter = false
  view = 'tests'
  selected = report.rows.find((r) => r.status !== 'pass')?.id
  draw()
  note('已核对外部检索日志，不含答案生成质量。')
}
function pickFiles(kind) {
  fileAction = kind
  const el = $('files')
  el.value = ''
  el.multiple = kind === 'importdoc'
  el.accept = el.multiple ? '.md,.txt,.markdown' : '.json'
  el.click()
}
$('files').onchange = async (e) => {
  const kind = fileAction
  const files = Array.from(e.target.files)
  if (!files.length) return
  try {
    if (files.length > 100 || files.reduce((n, f) => n + f.size, 0) > 4194304)
      throw Error('最多 100 个文件，合计不超过 4 MiB。')
    const read = async (file) => {
      const data = await file.arrayBuffer()
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(data)
      } catch {
        throw Error('无法读取文本，请使用 UTF-8 编码。')
      }
    }
    if (kind === 'importdoc') {
      const docs = [...project.documents]
      for (const f of files) {
        if (!/\.(?:md|txt|markdown)$/i.test(f.name))
          throw Error('仅支持 .md、.markdown 和 .txt 文件。')
        docs.push({ id: id('doc', docs), title: f.name, access: 'staff', markdown: await read(f) })
      }
      await change('documents', docs, { next: 'docs' })
      note('已导入 ' + files.length + ' 篇文档，默认仅员工可见。')
    } else {
      const data = JSON.parse(await read(files[0]))
      if (kind === 'trace') useTrace(data)
      else if (safeChange()) await apply(data, { reset: true, next: 'tests', pick: null })
    }
    dialog.close()
  } catch (error) {
    const message = error instanceof SyntaxError ? '无法解析 JSON，请检查文件格式。' : error.message
    if (dialog.open) $('error').textContent = message
    else note(message, true)
  }
}
function trace() {
  modal(
    '导入检索日志',
    '<p>把现有检索系统的结果导出为 JSON。每道题一行，id 为问题 ID，hits 是按排名排列的文档 ID，不含问题、原文或密钥。以下为空模板，需填入真实命中。</p><pre>' +
      escape(
        JSON.stringify(
          {
            version: 1,
            k: project.k,
            rows: project.cases.slice(0, 1).map((c) => ({ id: c.id, hits: [] })),
          },
          null,
          2,
        ),
      ) +
      '</pre><div class="actions">' +
      btn('下载完整模板', 'tracefile', 'down') +
      (demo ? btn('查看越权示例', 'traceexample', 'trace') : '') +
      btn('选择 JSON', 'importtrace', 'open', 'primary') +
      '</div>',
  )
}
const actions = {
  close: () => dialog.close(),
  new: () =>
    modal('新建项目', field('项目名称', 'name', '', 80), '创建', async ({ name }) => {
      if (!safeChange()) return
      searchState = { role: 'customer', query: '' }
      await apply({ version: 1, name, documents: [], cases: [], k: 3 }, { next: 'docs' })
    }),
  rename: () =>
    modal('修改项目名称', field('项目名称', 'name', project.name, 80), '确认', ({ name }) =>
      change('name', name),
    ),
  open: () => pickFiles('open'),
  importdoc: () => pickFiles('importdoc'),
  importtrace: () => pickFiles('trace'),
  save: () => {
    download('workspace.json', JSON.stringify(project, null, 2))
    dirty = false
    draw()
    note('下载已请求。项目文件包含文档原文，请妥善保存。')
  },
  tracefile: () =>
    download(
      'trace.json',
      JSON.stringify(
        { version: 1, k: project.k, rows: project.cases.map((c) => ({ id: c.id, hits: [] })) },
        null,
        2,
      ),
    ),
  traceexample: () => {
    useTrace(sampleTrace)
    dialog.close()
  },
  trace,
  report: exportReport,
  batch,
  sample: () => {
    if (safeChange())
      return apply(sample, { next: 'tests', reset: true, example: true, pick: 'q2' })
  },
  pick: (key) => {
    selected = key
    drawTests()
    if (matchMedia('(max-width: 1080px)').matches) $('detail').focus()
    else document.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true })
  },
  '': () => {
    filter = false
    drawTests()
  },
  failed: () => {
    filter = true
    drawTests()
  },
  addcase: () => editCase(),
  editcase: editCase,
  fromsearch: () => editCase(null, searchState),
  adddoc: () => editDoc(),
  editdoc: editDoc,
  run: async () => {
    note('正在执行本地检索…')
    await new Promise((resolve) => setTimeout(resolve, 20))
    report = await evaluate(project)
    traceMode = false
    filter = false
    draw()
    note('本地验收完成 · ' + report.passed + ' / ' + report.total + ' 通过')
  },
  help: () =>
    modal(
      '如何验收企业知识库',
      '<h3>1　导入资料</h3><p>新建项目后导入 UTF-8 的 Markdown 或 TXT。确认每篇文档的可见范围。导入文件只在本机内存中处理。</p>' +
        '<h3>2　用真实提问验收</h3><p>添加问题、身份与预期文档。Top K 指检查前几个片段。先试试在示例的退款正文中加入「到账」，再看第 2 题是否通过。</p>' +
        '<h3>3　验证现有 RAG 系统</h3><p>选择「导入检索日志」，导入完整的脱敏排序结果。外部日志包含客户不能访问的员工文档时，标记越权。修改工作区后需重新导入日志。</p>' +
        '<h3>4　保存交付物</h3><p>项目 JSON 包含原文与问题，可重新打开。CSV 只含序号、身份、检索设置和结果，不含问题与原文。这里只评估检索，未验证生成答案、在线权限或模型效果。</p>',
    ),
}
document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-act]')
  if (!button) return
  const key = button.dataset.act
  try {
    if (['docs', 'tests', 'search'].includes(key)) {
      view = key
      draw()
      $('main').focus({ preventScroll: true })
      return
    }
    await actions[key]?.(button.dataset.id)
  } catch (error) {
    note(error.message, true)
  }
})
document.addEventListener('change', async (e) => {
  if (e.target.id === 'k') await change('k', Number(e.target.value))
})
window.addEventListener('beforeunload', (event) => {
  if (dirty) {
    event.preventDefault()
    event.returnValue = true
  }
})
apply(sample, { reset: true, example: true, pick: 'q2' }).catch((error) =>
  note(error.message, true),
)
