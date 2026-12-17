const mediaDark = matchMedia('(prefers-color-scheme: dark)')
if (!document.documentElement.dataset.theme)
  document.documentElement.dataset.theme = mediaDark.matches ? 'dark' : 'light'
const root = document.documentElement
const t = (zh, en) => (root.lang.startsWith('zh') ? zh : en)
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))
const on = (id, fn) => {
  if ($(id)) $(id).addEventListener('click', fn)
}
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('#search kbd').textContent = 'Ctrl K'
const syncThemeButton = () => {
  const btn = $('#theme')
  if (!btn) return
  const dark = root.dataset.theme === 'dark'
  btn.setAttribute('aria-pressed', String(dark))
  btn.title = dark ? t('切换到浅色主题', 'Switch to light theme') : t('切换到深色主题', 'Switch to dark theme')
}
syncThemeButton()
mediaDark.addEventListener?.('change', (e) => {
  try {
    if (localStorage.getItem('dsh-app-theme')) return
  } catch {}
  root.dataset.theme = e.matches ? 'dark' : 'light'
  syncThemeButton()
})
const show = (el, val) => el.setAttribute('aria-expanded', String(val))
const toggle = (button) => {
  const target = document.getElementById(button.getAttribute('aria-controls'))
  const opening = !target.classList.contains('visible')
  target.classList.toggle('visible', opening)
  show(button, opening)
  if (opening) target.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
}
on('#menu', (e) => toggle(e.currentTarget))
on('.doc-toggle', (e) => toggle(e.currentTarget))
on('#theme', () => {
  const dark = root.dataset.theme === 'dark'
  root.dataset.theme = dark ? 'light' : 'dark'
  syncThemeButton()
  try {
    localStorage.setItem('dsh-app-theme', root.dataset.theme)
  } catch {}
})
const openMenus = () => $$('#menu[aria-expanded=true], .doc-toggle[aria-expanded=true]')
document.addEventListener('click', (e) => {
  for (const button of openMenus()) {
    const target = document.getElementById(button.getAttribute('aria-controls'))
    if (target && !target.contains(e.target) && !button.contains(e.target)) toggle(button)
  }
})
for (const button of $$('.copy'))
  button.onclick = async () => {
    const text = button.closest('.snippet').querySelector('code')
    const label = button.lastChild
    try {
      await navigator.clipboard.writeText(text.textContent.trimEnd())
      label.textContent = t('已复制', 'Copied')
      button.classList.add('copied')
    } catch {
      const range = new Range()
      range.selectNodeContents(text)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      label.textContent = t('请手动复制', 'Select & copy')
    }
    clearTimeout(button._copyTimer)
    button._copyTimer = setTimeout(() => {
      label.textContent = t('复制', 'Copy')
      button.classList.remove('copied')
    }, 1800)
  }
for (const group of $$('[data-tabs]')) {
  const tabs = Array.from(group.querySelectorAll('[role="tab"]'))
  const panels = Array.from(group.querySelectorAll('[role="tabpanel"]'))
  const activate = (next, focus = false) => {
    for (const tab of tabs) {
      const active = tab === next
      tab.setAttribute('aria-selected', String(active))
      tab.tabIndex = active ? 0 : -1
    }
    for (const panel of panels) panel.hidden = panel.id !== next.getAttribute('aria-controls')
    if (focus) next.focus()
  }
  for (const tab of tabs) {
    tab.addEventListener('click', () => activate(tab))
    tab.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(tab)
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        activate(tabs[(i + 1) % tabs.length], true)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        activate(tabs[(i - 1 + tabs.length) % tabs.length], true)
      } else if (e.key === 'Home') {
        e.preventDefault()
        activate(tabs[0], true)
      } else if (e.key === 'End') {
        e.preventDefault()
        activate(tabs[tabs.length - 1], true)
      }
    })
  }
}
const outline = $$('.outline a[href^="#"]')
const sections = outline.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1))))
if (sections.length) {
  function sync() {
    const current = sections.findLastIndex((item) => item && item.getBoundingClientRect().top < 145)
    outline.forEach((item, i) => item.classList.toggle('active', i === current))
  }
  sync()
  window.addEventListener('scroll', sync, { passive: true })
}
const dialog = $('#find'),
  input = $('#query'),
  output = $('#matches')
let catalog,
  cursor = -1
function mark(chosen) {
  const hits = Array.from(output.querySelectorAll('a'))
  cursor = chosen
  hits.forEach((a, i) => a.classList.toggle('chosen', i === chosen))
  hits[chosen]?.scrollIntoView({ block: 'nearest' })
}
function match() {
  if (!catalog) return
  const words = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const candidates = []
  for (const row of catalog) {
    const title = row.title.toLowerCase()
    let rank = 0
    for (const word of words) {
      if (title === word) rank += 100
      else if (title.includes(word)) rank += 20
      else if (row.group.toLowerCase().includes(word)) rank += 8
      else if (row.body.toLowerCase().includes(word)) rank++
      else {
        rank = -1
        break
      }
    }
    if (rank < 0) continue
    if (!words.length) {
      if (!/\/docs\/(quickstart|workspace|service|community|reference|api|enterprise-guide|distribution)\/$/.test(row.url)) continue
    } else if (/^(处理错误和事件流|Errors and streaming)$/.test(row.title)) {
      rank += 4
    }
    candidates.push({ row, rank })
  }
  output.replaceChildren()
  cursor = -1
  for (const { row } of candidates.sort((a, b) => b.rank - a.rank).slice(0, 18)) {
    const link = document.createElement('a')
    link.href = row.url
    const category = document.createElement('small')
    category.textContent = row.group
    const label = document.createElement('strong')
    label.textContent = row.title
    link.append(category, label)
    if (words.length) {
      const pos = row.body.toLowerCase().indexOf(words[0])
      if (pos !== -1) {
        const summary = document.createElement('span')
        summary.textContent = (pos > 24 ? '…' : '') + row.body.slice(Math.max(0, pos - 24), pos + 58)
        link.append(summary)
      }
    }
    link.onclick = () => dialog.close()
    output.append(link)
  }
  if (!candidates.length)
    output.textContent = t(
      '没有找到结果。试试“插件”、“审批”或“RAGFlow”。',
      'No results. Try “plugin”, “approval” or “RAGFlow”.',
    )
}
async function search() {
  dialog.showModal()
  input.focus()
  input.select()
  if (!catalog) {
    output.textContent = t('正在载入索引…', 'Loading index…')
    try {
      const response = await fetch(root.dataset.home + 'search.json')
      if (!response.ok) throw Error()
      catalog = await response.json()
    } catch {
      output.textContent = t(
        '索引载入失败，请检查连接后重试。',
        'Could not load the index. Check the connection and try again.',
      )
      return
    }
  }
  match()
}
on('#search', search)
function revealSection() {
  let target
  try { target = document.getElementById(decodeURIComponent(location.hash.slice(1))) }
  catch { return }
  if (!target) return
  const reference = target.closest('details.reference')
  if (reference) {
    reference.open = true
    target.scrollIntoView({ block: 'start' })
  }
}
revealSection()
window.addEventListener('hashchange', revealSection)
on('#find button', () => dialog.close())
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close()
})
input.addEventListener('input', match)
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (dialog.open) dialog.close()
    else search()
  }
  if (e.key === 'Escape') for (const btn of openMenus()) toggle(btn)
  if (!dialog.open || e.target !== input) return
  const links = Array.from(output.querySelectorAll('a'))
  if (!links.length) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    mark((cursor + (e.key === 'ArrowDown' ? 1 : cursor === -1 ? 0 : -1) + links.length) % links.length)
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    links[Math.max(cursor, 0)].click()
  }
})
if ($('#run')) {
  let selected = 'standard',
    seq = 0
  const scenarios = {
    standard: t(
      '本人订单 A41 已签收 3 天，政策允许 7 天内退货。',
      'Order A41 arrived 3 days ago. The policy allows returns within 7 days.',
    ),
    expired: t(
      '订单 B12 已签收 9 天。即使流程成功，业务规则也会拒绝过期申请。',
      'Order B12 arrived 9 days ago. The workflow succeeds but the policy disallows a return.',
    ),
    retry: t(
      '政策查询首次遇到 TENANT_BUSY，只重试这个只读节点。',
      'The policy lookup hits TENANT_BUSY on its first attempt. Only that read is retried.',
    ),
    denied: t(
      '切换到另一位用户。订单查询被拒，后续草稿不会生成。',
      'A different user requests A41. Access is denied and the draft is skipped.',
    ),
  }
  const names = {
    policy: t('政策检索', 'Policy'),
    delivery: t('订单查询', 'Order'),
    draft: t('回复草稿', 'Draft'),
  }
  const states = {
    succeeded: t('成功', 'Succeeded'),
    failed: t('失败', 'Failed'),
    cancelled: t('已取消', 'Cancelled'),
    skipped: t('已跳过', 'Skipped'),
  }
  const slot = (node, val) => {
    $('[data-node="' + node + '"] strong').textContent = val
  }
  const status = $('#run-info'),
    trace = $('#trace'),
    run = $('#run'),
    runner = $('.runner')
  async function execute() {
    const id = ++seq,
      scenario = selected
    const order = scenario === 'expired' ? 'B12' : 'A41'
    $('#prompt').textContent = t(`订单 ${order} 还能退货吗？`, `Can I still return order ${order}?`)
    if ($('#explain')) $('#explain').textContent = scenarios[scenario]
    trace?.replaceChildren()
    $$('.task,.result').forEach((el) => {
      el.dataset.status = ''
      slot(el.dataset.node, '…')
    })
    $('.result small').textContent = ''
    runner.classList.add('running')
    run.disabled = true
    status.textContent = t('正在运行…', 'Running…')
    try {
      const { runDemo } = await import('./demo.js')
      const result = await runDemo(scenario)
      if (id !== seq) return
      for (const row of result.trace) {
        $('[data-node="' + row.name + '"]').dataset.status = row.status
        if (trace) {
          const tr = trace.insertRow()
          tr.dataset.state = row.status
          for (const text of [names[row.name], states[row.status], row.attempts, row.durationMs + ' ms'])
            tr.insertCell().textContent = text
        }
      }
      const { error, remaining, elapsed, source } = result
      const cause = (node) => states[result.trace.find((r) => r.name === node).status]
      slot('policy', error ? cause('policy') : t('签收后 7 天内', '7-day return window'))
      slot(
        'delivery',
        error ? cause('delivery') : t('已签收 ' + elapsed + ' 天', 'Delivered ' + elapsed + ' days ago'),
      )
      slot(
        'draft',
        error
          ? t('未生成回复', 'Draft skipped')
          : remaining
            ? t('还可在 ' + remaining + ' 天内申请退货', remaining + ' days left to request a return')
            : t('已超过退货期限', 'Return window closed'),
      )
      $('.result small').textContent = error || source + ' · v1'
      status.textContent = error
        ? t('无权查看此订单', 'Access denied')
        : t('已完成 · ', 'Completed · ') + result.trace.length + t(' 个节点', ' steps')
      run.lastChild.textContent = t(' 再次运行', ' Run again')
    } catch {
      if (id === seq)
        status.textContent = t('运行失败，请刷新重试', 'Run failed. Refresh and try again.')
    } finally {
      if (id === seq) {
        runner.classList.remove('running')
        run.disabled = false
      }
    }
  }
  on('#run', execute)
  for (const button of $$('[data-case]'))
    button.onclick = () => {
      selected = button.dataset.case
      for (const el of $$('[data-case]')) el.setAttribute('aria-pressed', String(el === button))
      execute()
    }
  if (trace) execute()
}

const methodFilter = $('#method-filter')
if (methodFilter) {
  const sections = $$('.method-index section')
  const filterMethods = () => {
    const term = methodFilter.value.trim().toLowerCase().replace(/\(\)$/, '')
    for (const section of sections) {
      const groupMatches = section.querySelector('a').textContent.toLowerCase().includes(term)
      const entries = [...section.querySelectorAll('div a')]
      for (const entry of entries)
        entry.hidden = !groupMatches && !entry.textContent.toLowerCase().includes(term)
      section.hidden = entries.every(entry => entry.hidden)
    }
    $('.method-index [role=status]').hidden = sections.some(section => !section.hidden)
  }
  methodFilter.addEventListener('input', filterMethods)
  filterMethods()
}
