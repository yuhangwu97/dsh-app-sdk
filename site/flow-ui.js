import { downloadProject } from './project.js'
import { plan, runFlow, sampleFlow, exportCode, limit } from './flow-core.js?v=3'
import { targets, workflowProject } from './assets/flow-export.js'
const t = (zh, en) => (document.documentElement.lang.startsWith('zh') ? zh : en)
const $ = (id) => document.getElementById('wf-' + id)
const el = (name, text, parent) => {
  const e = document.createElement(name)
  e.textContent = text
  parent.append(e)
  return e
}
const messages = {
  name: t(
    '名称须唯一，以字母开头，仅支持英文字母、数字、下划线与连字符。',
    'Use unique names starting with a letter, then letters, digits, underscores or hyphens.',
  ),
  cycle: t('发现循环依赖，请取消一条上游连线。', 'Cycle detected. Remove an upstream connection.'),
  settings: t(
    '请填写知识文本、匹配词及判断结果。',
    'Fill in the knowledge text, keyword and rule results as applicable.',
  ),
  input: t('请输入试运行内容。', 'Enter a workflow input.'),
}
const kinds = {
  lookup: [t('知识检索', 'Knowledge lookup'), t('知识文本，每行一条', 'One passage per line')],
  match: [t('关键词判断', 'Keyword rule'), t('关键词，区分大小写', 'Keyword, case-sensitive')],
  merge: [t('合并文本', 'Merge text'), t('前缀，可留空', 'Optional prefix')],
}
let graph,
  active,
  revision = 0,
  drag,
  portrait
const current = () => graph.nodes[active]
function draw(levels) {
  const board = $('graph')
  board.replaceChildren()
  const places = []
  const rows = Math.max(...levels.map((l) => l.length))
  portrait = $('board').clientWidth < 552
  const width = portrait ? rows * 154 + 8 : levels.length * 182 + 6
  const height = portrait ? levels.length * 112 + 8 : rows * 104 + 50
  board.style.width = width + 'px'
  board.style.height = height + 'px'
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', width)
  svg.setAttribute('height', height)
  board.append(svg)
  levels.forEach((level, col) =>
    level.forEach((idx, k) => {
      const offset = k + (rows - level.length) / 2
      const x = portrait ? 10 + 154 * offset : 23 + 182 * col,
        y = portrait ? 24 + 112 * col : 40 + offset * 104
      places[idx] = { x, y }
      const node = graph.nodes[idx]
      const button = el('button', '', board)
      button.style.left = x + 'px'
      button.style.top = y + 'px'
      button.setAttribute('aria-pressed', String(idx === active))
      button.title = node.name
      el('small', kinds[node.kind][0], button)
      el('strong', node.name || '—', button)
      button.dataset.idx = idx
      button.onclick = () => select(idx)
      button.draggable = true
      button.ondragstart = (e) => {
        drag = idx
        e.dataTransfer.setData('text/plain', node.name)
      }
      button.ondragend = () => {
        drag = undefined
        board.querySelector('.over')?.classList.remove('over')
      }
      button.ondragover = (e) => {
        if (drag !== undefined && drag !== idx) {
          e.preventDefault()
          button.classList.add('over')
        }
      }
      button.ondragleave = () => button.classList.remove('over')
      button.ondrop = (e) => {
        if (drag === undefined || drag === idx) return
        e.preventDefault()
        if (!node.deps.includes(drag)) node.deps.push(drag)
        drag = undefined
        refresh(idx)
      }
    }),
  )
  graph.nodes.forEach(({ deps }, idx) =>
    deps.forEach((dep) => {
      const { x, y } = places[idx],
        origin = places[dep]
      const a = origin.x + 142,
        b = origin.y + 36,
        end = y + 36
      const path = document.createElementNS(svg.namespaceURI, 'path')
      const route =
        x - a > 90
          ? `H${a + 15} V${origin.y - 14} H${x - 15} V${end} H${x}`
          : `C${a + 23} ${b},${x - 23} ${end},${x} ${end}`
      path.setAttribute('d', `M${a} ${b} ${route} m-6 -4 l6 4 -6 4`)
      if (portrait) {
        const sx = origin.x + 71,
          sy = origin.y + 72,
          ex = x + 71
        const down =
          y - sy > 90
            ? `V${sy + 18} H${origin.x - 6} V${y - 13} H${ex} V${y}`
            : `C${sx} ${sy + 23},${ex} ${y - 23},${ex} ${y}`
        path.setAttribute('d', `M${sx} ${sy} ${down} m-4 -6 l4 6 4 -6`)
      }
      path.setAttribute('stroke', dep === active || idx === active ? 'var(--accent)' : 'var(--mute)')
      svg.append(path)
    }),
  )
}
let archive,
  file,
  downloading = false
const requested = new URL(location.href).searchParams.get('client')
$('client').value = Object.hasOwn(targets, requested) ? requested : 'node'
function showFile(name) {
  file = name
  $('filename').textContent = file || ''
  $('code').textContent = archive?.files[file] || ''
  for (const button of $('file-tabs').children) {
    button.setAttribute('aria-pressed', String(button.textContent === file))
  }
  const pre = $('code').closest('pre')
  pre.scrollTop = pre.scrollLeft = 0
}
function renderExport(valid) {
  const target = $('client').value
  const client = targets[target]
  document.querySelector('.locale').search = '?client=' + target
  $('entry').textContent = client.file
  $('runtime').textContent = client.requires
  $('command').textContent = client.command + t(' "换货"', ' "exchange"')
  archive = valid ? workflowProject(graph, target, exportCode, t) : null
  $('zip').disabled = downloading || !archive
  $('view').disabled = !archive
  $('file-tabs').replaceChildren()
  for (const name of Object.keys(archive?.files || {})) {
    const btn = el('button', name, $('file-tabs'))
    btn.type = 'button'
    btn.onclick = () => showFile(name)
  }
  showFile(archive && Object.hasOwn(archive.files, file) ? file : archive?.entry)
}
$('client').onchange = () => {
  const url = new URL(location.href)
  url.searchParams.set('client', $('client').value)
  history.replaceState(null, '', url)
  file = undefined
  $('download').textContent = ''
  renderExport(!!archive)
}
$('view').onclick = () => {
  $('preview').open = true
  $('preview').scrollIntoView({ block: 'start' })
}
function update() {
  revision++
  $('results').replaceChildren()
  $('status').textContent = t('等待运行', 'Ready')
  $('size').textContent = graph.nodes.length + ' / ' + limit + t(' 个节点', ' steps')
  $('alert').textContent = ''
  $('download').textContent = ''
  let levels
  try {
    levels = plan(graph).levels
  } catch (error) {
    $('alert').textContent = messages[error.message] || t('请检查工作流。', 'Check the workflow.')
  }
  $('run').disabled = !levels
  renderExport(!!levels)
  $('add').disabled = graph.nodes.length >= limit
  $('remove').disabled = graph.nodes.length <= 1
  draw(levels || graph.nodes.map((node, i) => [i]))
}
function select(idx) {
  active = idx
  const node = current()
  for (const key of ['name', 'kind', 'value', 'yes', 'no']) $(key).value = node[key] || ''
  $('label').textContent = kinds[node.kind][1]
  $('rule').hidden = node.kind !== 'match'
  $('links').replaceChildren()
  graph.nodes.forEach((parent, i) => {
    if (i === idx) return
    const label = el('label', '', $('links'))
    const box = el('input', '', label)
    box.type = 'checkbox'
    box.checked = node.deps.includes(i)
    box.onchange = () => {
      node.deps = box.checked
        ? [...node.deps, i].sort((a, b) => a - b)
        : node.deps.filter((j) => j !== i)
      update()
    }
    label.append(parent.name || '#' + (i + 1))
  })
  for (const button of $('graph').querySelectorAll('button'))
    button.setAttribute('aria-pressed', String(Number(button.dataset.idx) === idx))
}
function refresh(idx) {
  $('input').value = graph.input
  $('limit').value = graph.concurrency
  select(idx)
  update()
}
function reset() {
  graph = sampleFlow(t)
  refresh(1)
}
$('reset').onclick = reset
$('input').oninput = () => {
  graph.input = $('input').value
  update()
}
$('limit').onchange = () => {
  graph.concurrency = Number($('limit').value)
  update()
}
for (const key of ['name', 'value', 'yes', 'no'])
  $(key).oninput = () => {
    current()[key] = $(key).value
    update()
  }
$('kind').onchange = () => {
  const kind = $('kind').value
  const preset = sampleFlow(t).nodes.find((n) => n.kind === kind)
  graph.nodes[active] = { ...preset, name: current().name, deps: current().deps }
  refresh(active)
}
$('add').onclick = () => {
  let idx = 1
  while (graph.nodes.some((n) => n.name === 'step' + idx)) idx++
  graph.nodes.push({ name: 'step' + idx, kind: 'merge', value: '', deps: [active] })
  refresh(graph.nodes.length - 1)
  $('graph').querySelector('[aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'nearest' })
  $('name').select()
}
$('remove').onclick = () => {
  graph.nodes.splice(active, 1)
  for (const node of graph.nodes)
    node.deps = node.deps.filter((i) => i !== active).map((i) => (i > active ? i - 1 : i))
  refresh(0)
}
$('run').onclick = async () => {
  const id = revision
  $('run').disabled = true
  $('status').textContent = t('执行中', 'Running')
  try {
    const sdk = await import('./demo.js')
    if (id !== revision) return
    const { results, trace } = await runFlow(graph, sdk)
    if (id !== revision) return
    $('results').replaceChildren()
    for (const { name, durationMs } of trace) {
      const row = el('div', '', $('results'))
      el('strong', name, row)
      el('small', durationMs + ' ms', row)
      el('pre', results[name], row)
    }
    $('status').textContent = t('执行成功', 'Completed')
    if ($('results').getBoundingClientRect().bottom > window.innerHeight)
      $('status').scrollIntoView({ block: 'start' })
  } catch {
    if (id === revision)
      $('status').textContent = t(
        '运行失败，请检查输入和网络。',
        'Run failed. Check inputs and connectivity.',
      )
  } finally {
    if (id === revision) $('run').disabled = false
  }
}
$('zip').onclick = async () => {
  if (!archive || downloading) return
  const snapshot = archive
  try {
    downloading = $('zip').disabled = true
    $('download').textContent = t('正在生成项目…', 'Preparing ZIP…')
    await downloadProject(snapshot.name, snapshot.files, snapshot.scripts)
    $('download').textContent =
      snapshot.name +
      '.zip · ' +
      (archive === snapshot
        ? t('已生成，解压后运行 npm run quickstart', 'Ready. Extract and run npm run quickstart.')
        : t(
            '已下载点击时的版本，请重新导出修改。',
            'The ZIP contains the previous selection. Export again for the latest changes.',
          ))
  } catch {
    $('download').textContent = t(
      '导出失败，请检查网络后重试。',
      'Export failed. Check your connection and try again.',
    )
  } finally {
    downloading = false
    $('zip').disabled = !archive
  }
}
$('load').onclick = () => $('file').click()
$('file').onchange = async () => {
  const file = $('file').files[0]
  if (!file) return
  $('file').value = ''
  try {
    if (file.size > 200000) throw Error()
    const next = JSON.parse(await file.text())
    plan(next)
    graph = next
    refresh(0)
  } catch {
    $('alert').textContent = t(
      '无效的工作流文件，已保留当前设置。',
      'Invalid workflow. Your settings were preserved.',
    )
  }
}
reset()
$('editor').disabled = false
$('loading').hidden = true

new ResizeObserver(() => {
  const narrow = $('board').clientWidth < 552
  if (portrait === narrow) return
  let levels
  try {
    levels = plan(graph).levels
  } catch {
    levels = graph.nodes.map((_, i) => [i])
  }
  draw(levels)
}).observe($('board'))
