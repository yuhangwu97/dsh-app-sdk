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
  input.onchange = async () => {
    const file = input.files[0]
    if (!file) return
    data.hidden = true
    message.textContent = ''
    try {
      if (file.size > 256000) throw Error()
      const r = JSON.parse(await file.text())
      if (input.files[0] !== file) return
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
      if (input.files[0] !== file) return
      message.textContent = t(
        '无法读取报告。请选择本页示例项目生成的 compatibility.json，最大 256 KB。',
        'Choose a valid compatibility.json from the generated project, up to 256 KB.',
      )
    }
  }
  // A native file picker may finish before the module graph has loaded.
  if (input.files.length) input.onchange()
}
if (typeof document !== 'undefined') mount()
