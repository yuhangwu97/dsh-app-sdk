import { validBatch } from './batch-core.js'
import { clients, validSource } from './starter.js'
const tool = (value) => typeof value === 'string' && /^[A-Za-z][a-zA-Z0-9_-]{0,63}$/.test(value)

export function validReport(r) {
  if (
    !r ||
    r.schema !== 'dsh-compat/1' ||
    !validSource(r.selector) ||
    (r.selector.startsWith('github:') && !r.selector.includes('#')) ||
    typeof r.client !== 'string' ||
    !Object.hasOwn(clients, r.client) ||
    typeof r.checkedAt !== 'string' ||
    !Number.isFinite(Date.parse(r.checkedAt)) ||
    typeof r.sdk !== 'string' ||
    !/^\d+\.\d+\.\d+[-.a-zA-Z0-9+]*$/.test(r.sdk) ||
    typeof r.node !== 'string' ||
    !/^v\d+\.\d+\.\d+$/.test(r.node) ||
    !Array.isArray(r.tools) ||
    !r.tools.every(tool) ||
    new Set(r.tools).size !== r.tools.length ||
    typeof r.contextChecked !== 'boolean' ||
    !(r.tool === null || tool(r.tool)) ||
    !r.stages
  )
    return false
  const { install, discovery, call } = r.stages
  if (install === 'fail') return discovery === 'skip' && call === 'skip'
  if (install !== 'pass') return false
  if (discovery === 'fail') return call === 'skip'
  if (discovery !== 'pass' || (!r.contextChecked && !r.tools.length)) return false
  return r.tool === null
    ? call === 'skip'
    : r.tools.includes(r.tool) && ['pass', 'executed', 'fail'].includes(call)
}

function mount() {
  const $ = (selector) => document.querySelector(selector)
  const t = (zh, en) => (document.documentElement.lang.startsWith('zh') ? zh : en)
  const input = $('#receipt-file'),
    data = $('#report-data'),
    message = $('#report-message')
  const selected = new URL(location.href).searchParams.get('client')
  if (Object.hasOwn(clients, selected)) {
    for (const a of document.querySelectorAll('.compat-build,.release-checks tbody a,.locale'))
      a.search = '?client=' + selected
  }
  const labels = {
    install: t('插件安装', 'Installation'),
    discovery: t('工具发现', 'Discovery'),
    call: t('调用结果', 'Call result'),
    pass: t('通过', 'Passed'),
    fail: t('失败', 'Failed'),
    skip: t('未运行', 'Skipped'),
    executed: t('已执行，待核对', 'Ran without matching fixture'),
  }
  const results = $('#batch-results')
  function item(parent, tag, text, status) {
    const node = document.createElement(tag)
    node.textContent = text
    if (status) node.dataset.status = status
    parent.append(node)
    return node
  }
  function renderBatch(r, sample) {
    const stats = $('#batch-stats')
    stats.replaceChildren()
    $('#batch-meta').textContent = [
      sample ? t('项目实测样例', 'Sample run') : t('本机自检 · 未签名', 'Local report · unsigned'),
      'SDK ' + r.sdk,
      r.node,
      new Date(r.checkedAt).toLocaleString(),
      r.mode === 'call' ? t('调用检测', 'Invocation') : t('仅发现', 'Discovery only'),
    ].join(' · ')
    const counters = {
      total: t('检测总数', 'Total'),
      installed: t('安装成功', 'Installed'),
      discovered: t('发现通过', 'Discovered'),
      matched: t('结果匹配', 'Matched'),
      executed: t('调用无基准', 'No fixture'),
      skipped: t('跳过调用', 'Call skipped'),
      failed: t('失败项', 'Failed'),
    }
    for (const [key, title] of Object.entries(counters)) {
      const card = item(stats, 'div', title)
      item(
        card,
        'strong',
        r.summary[key],
        key === 'failed' && r.summary[key] ? 'fail' : key === 'matched' ? 'pass' : '',
      )
    }
    const buttons = [...document.querySelectorAll('#batch-filters button')]
    const headers = Array.from(
      document.querySelectorAll('#batch-results th'),
      (th) => th.textContent,
    )
    const body = $('#batch-results tbody')
    function filter(kind) {
      for (const button of buttons)
        button.setAttribute('aria-pressed', String(button.dataset.filter === kind))
      body.replaceChildren()
      for (const row of r.results) {
        const { install, discovery, call } = row.stages
        if (kind === 'failed' && !row.errorCode) continue
        if (kind === 'pending' && (row.errorCode || call === 'pass')) continue
        const tr = item(body, 'tr', '')
        item(tr, 'td', row.selector)
        item(tr, 'td', labels[install], install)
        item(
          tr,
          'td',
          discovery === 'pass'
            ? row.tools.join(', ') || t('上下文通过', 'Context checked')
            : labels[discovery],
          discovery,
        )
        const cell = item(tr, 'td', call === 'pass' ? t('结果匹配', 'Matched') : labels[call], call)
        if (row.tool) item(cell, 'small', row.tool)
        item(tr, 'td', row.errorCode || '—', row.errorCode ? 'fail' : '')
        for (const cell of tr.cells) cell.dataset.label = headers[cell.cellIndex]
      }
      $('#batch-shown').textContent = body.children.length + ' / ' + r.results.length
    }
    for (const button of buttons) button.onclick = () => filter(button.dataset.filter)
    filter('all')
    results.hidden = false
    results.focus({ preventScroll: true })
    results.scrollIntoView({ block: 'start' })
  }
  let latest = 0
  async function load(file) {
    const current = ++latest
    data.hidden = results.hidden = true
    message.textContent = ''
    try {
      if (file && file.size > 4194304) throw Error()
      const r = file
        ? JSON.parse(await file.text())
        : await fetch(new URL('./batch-receipt.json', import.meta.url)).then((r) => r.json())
      if (current !== latest) return
      if (validBatch(r, validReport)) {
        renderBatch(r, !file)
        message.textContent = t('批量报告已载入。', 'Batch loaded.')
        return
      }
      if (!validReport(r)) throw Error()
      $('#report-data strong').textContent = r.selector
      $('#report-data p').textContent = [
        clients[r.client].label,
        'SDK ' + r.sdk,
        r.node,
        new Date(r.checkedAt).toLocaleString(),
      ].join(' · ')
      const list = $('#report-data dl')
      list.replaceChildren()
      for (const name of ['install', 'discovery', 'call']) {
        const title = document.createElement('dt')
        const detail = document.createElement('dd')
        const status = r.stages[name]
        title.textContent = labels[name]
        detail.dataset.status = status
        detail.textContent =
          name === 'call' && status === 'pass' ? t('与预期一致', 'Matched fixture') : labels[status]
        if (name === 'discovery' && status === 'pass')
          detail.textContent += ' · ' + (r.tools.join(', ') || t('已验证上下文', 'Context checked'))
        if (name === 'call' && r.tool) detail.textContent += ' · ' + r.tool
        list.append(title, detail)
      }
      data.hidden = false
      message.textContent = t('本机自检，报告未签名。', 'Local self-check. Report is unsigned.')
    } catch {
      if (current !== latest) return
      message.textContent = t(
        '报告格式或统计不一致。请选择单项或批量 compatibility.json，最大 4 MiB。',
        'Choose a consistent single or batch compatibility.json, up to 4 MiB.',
      )
    }
  }
  input.onchange = () => {
    if (input.files[0]) load(input.files[0])
  }
  $('#batch-example').onclick = () => {
    input.value = ''
    load(null)
  }
  // A native file picker may finish before the module graph has loaded.
  if (input.files.length) input.onchange()
}
if (typeof document !== 'undefined') mount()
