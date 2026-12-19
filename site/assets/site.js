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
const plainLinkClick = (e) =>
  !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
const shortcut = $('#search kbd')
if (shortcut && !/Mac|iPhone|iPad/.test(navigator.platform)) shortcut.textContent = 'Ctrl K'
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
const openMenus = () => $$('#menu[aria-expanded="true"], .doc-toggle[aria-expanded="true"]')
const menuPanel = (button) => document.getElementById(button.getAttribute('aria-controls'))
const setMenu = (button, open) => {
  menuPanel(button)?.classList.toggle('visible', open)
  button.setAttribute('aria-expanded', String(open))
}
const closeMenus = () => {
  for (const button of openMenus()) setMenu(button, false)
  for (const details of $$('.tool-switch[open]')) details.open = false
}
for (const button of $$('#menu, .doc-toggle')) {
  button.addEventListener('click', () => {
    const opening = button.getAttribute('aria-expanded') === 'false'
    closeMenus()
    if (!opening) return
    const panel = menuPanel(button)
    if (!panel) return
    setMenu(button, true)
    const entry = panel.querySelector('a[aria-current]:not([aria-current="false"]), a.active') ||
      panel.querySelector('a[href], summary')
    entry?.focus()
  })
}
matchMedia('(max-width: 860px)').addEventListener?.('change', closeMenus)
on('#theme', () => {
  const dark = root.dataset.theme === 'dark'
  root.dataset.theme = dark ? 'light' : 'dark'
  syncThemeButton()
  try {
    localStorage.setItem('dsh-app-theme', root.dataset.theme)
  } catch {}
})
function dismissOutside(e) {
  const followsLink = e.type === 'click' && e.target.closest?.('a[href]') &&
    !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
  for (const button of openMenus()) {
    const panel = menuPanel(button)
    if (!panel || button.contains(e.target)) continue
    if (!panel.contains(e.target) || followsLink) {
      if (panel.contains(document.activeElement)) button.focus({ preventScroll: true })
      setMenu(button, false)
    }
  }
  for (const details of $$('.tool-switch[open]')) {
    if (!details.contains(e.target) || followsLink) details.open = false
  }
}
document.addEventListener('click', dismissOutside)
document.addEventListener('focusin', dismissOutside)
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
function sectionFromHash(hash) {
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)))
  } catch {
    return null
  }
}
const sections = outline.map((a) => sectionFromHash(a.hash))
if (sections.length) {
  function sync() {
    const offset = parseFloat(getComputedStyle(root).scrollPaddingTop) + 12
    const current = sections.findLastIndex((item) => item && item.getBoundingClientRect().top <= offset)
    outline.forEach((item, i) => {
      item.classList.toggle('active', i === current)
      if (i === current) item.setAttribute('aria-current', 'location')
      else item.removeAttribute('aria-current')
    })
  }
  sync()
  window.addEventListener('scroll', sync, { passive: true })
}
const dialog = $('#find'),
  tourDialog = $('#tour-player'),
  input = $('#query'),
  output = $('#matches'),
  findStatus = $('#find-status')
let catalog, catalogRequest, searchReturnFocus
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
      if (!/\/(docs\/(quickstart|workspace|service|community|reference|api|enterprise-guide|distribution)|preview(\/connect)?|articles|tours)\/$/.test(row.url)) continue
    } else if (/^(处理错误和事件流|Errors and streaming)$/.test(row.title)) {
      rank += 4
    }
    candidates.push({ row, rank })
  }
  const hits = candidates.sort((a, b) => b.rank - a.rank).slice(0, 18)
  output.replaceChildren()
  output.scrollTop = 0
  findStatus.textContent = words.length
    ? hits.length
      ? t(`显示 ${hits.length} 条结果`, `Showing ${hits.length} ${hits.length === 1 ? 'result' : 'results'}`)
      : t('没有找到结果。试试“插件”“审批”或“RAGFlow”。', 'No results. Try “plugin”, “approval” or “RAGFlow”.')
    : t('常用入口', 'Quick links')
  for (const { row } of hits) {
    const link = document.createElement('a')
    link.href = row.url
    link.addEventListener('focus', () => link.classList.add('chosen'))
    link.addEventListener('blur', () => link.classList.remove('chosen'))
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
    output.append(link)
  }
}

async function loadCatalog() {
  const response = await fetch(root.dataset.home + 'search.json')
  if (!response.ok) throw Error()
  const rows = await response.json()
  const playground = rows.find((row) => row.url === root.dataset.home + 'preview/')
  if (playground) {
    playground.body = playground.title + ' ' + playground.body
    playground.title = t('在线演练', 'Playground')
  }
  const articles = root.dataset.home + 'articles/'
  if (!rows.some((row) => row.url === articles)) {
    rows.push({
      url: articles,
      title: t('技术文章', 'Engineering notes'),
      group: 'DSH App SDK',
      body: t('文章目录', 'Articles index'),
    })
  }
  return rows
}

async function search() {
  if (dialog.open || tourDialog?.open) return
  const active = document.activeElement
  const inDisclosure = active?.closest('#topnav.visible, .docnav.visible, .tool-switch[open]')
  searchReturnFocus = active === document.body || inDisclosure ? $('#search') : active
  closeMenus()
  dialog.showModal()
  input.focus()
  input.select()
  if (!catalog) {
    findStatus.textContent = t('正在载入索引…', 'Loading index…')
    try {
      catalogRequest ??= loadCatalog()
      catalog = await catalogRequest
    } catch {
      catalogRequest = undefined
      findStatus.textContent = t(
        '索引载入失败，请检查连接后重试。',
        'Could not load the index. Check the connection and try again.',
      )
      return
    }
  }
  if (dialog.open) match()
}
on('#search', search)
if (typeof dialog.showModal === 'function') on('[data-site-search]', (e) => {
  if (!plainLinkClick(e)) return
  e.preventDefault()
  search()
})
const main = $('#main')
if (main && !main.hasAttribute('tabindex')) main.tabIndex = -1
function revealSection() {
  const target = sectionFromHash(location.hash)
  if (!target) return
  const reference = target.closest('details.reference')
  if (reference) {
    reference.open = true
    target.scrollIntoView({ block: 'start' })
  }
}
revealSection()
window.addEventListener('hashchange', revealSection)
on('#find .find-box button', () => dialog.close())
dialog.addEventListener('click', (e) => {
  if (e.target.closest('#matches a, a.find-tour')) {
    dialog.close()
  } else if (e.target === dialog) {
    const rect = dialog.getBoundingClientRect()
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      dialog.close()
  }
})
dialog.addEventListener('close', () => {
  if (dialog.open || tourDialog?.open) return
  const target = searchReturnFocus?.getClientRects().length ? searchReturnFocus : $('#search')
  target?.focus({ preventScroll: true })
})
input.addEventListener('input', match)
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.isComposing && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (tourDialog?.open) return
    if (dialog.open) dialog.close()
    else search()
  }
  if (e.key !== 'Escape' || dialog.open || tourDialog?.open) return
  const trigger = openMenus()[0] || $('.tool-switch[open] > summary')
  if (!trigger) return
  e.preventDefault()
  closeMenus()
  trigger.focus({ preventScroll: true })
})
dialog.addEventListener('keydown', (e) => {
  if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
  const links = [...output.querySelectorAll('a')]
  const active = links.indexOf(e.target)
  if (!links.length || (e.target !== input && active === -1)) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const next = e.key === 'ArrowDown' ? active + 1 : active === -1 ? links.length - 1 : active - 1
    const target = links[next] || input
    target.focus()
  }
  if (e.key === 'Enter' && e.target === input) {
    e.preventDefault()
    links[0].click()
  }
})
if (typeof tourDialog?.showModal === 'function') {
  const links = $$('[data-tour-open]')
  const panel = $('#tour-panel')
  const title = $('#tour-title')
  const groups = tourDialog.querySelectorAll('.tour-picker[data-tour-group]')
  const choices = tourDialog.querySelectorAll('[data-tour-select]')
  const hashFor = (link) => `#${link.id}`
  const tourLinkForHash = () => links.find((link) => hashFor(link) === location.hash)
  let returnFocus, selected, releaseMedia

  function loadMedia(media, status, playRequested, retry) {
    const video = media.localName === 'video'
    const playButton = video && !playRequested ? panel.querySelector('.tour-play') : null
    const events = new AbortController()
    const { signal } = events
    const listen = (name, handler) => media.addEventListener(name, handler, { signal })
    const loading = video ? t('正在缓冲视频…', 'Buffering video…') : t('正在加载动图…', 'Loading GIF…')
    let timer, failed = false

    function clearWait() {
      clearTimeout(timer)
      timer = undefined
    }

    function showStatus(message, action) {
      if (!status) return
      status.replaceChildren(message)
      if (action) status.append(' ', action)
      status.hidden = !message
    }

    function clearStatus() {
      clearWait()
      if (!failed && status && !status.hidden) showStatus('')
    }

    function waitForMedia() {
      if (!status || failed || timer !== undefined || status.textContent === loading || (video && media.paused)) return
      timer = setTimeout(() => {
        timer = undefined
        if (!signal.aborted && (!video || !media.paused)) showStatus(loading)
      }, 700)
    }

    function hidePlayButton() {
      if (!playButton || playButton.hidden) return
      if (document.activeElement === playButton) media.focus({ preventScroll: true })
      playButton.hidden = true
    }

    function reportError() {
      if (failed || !status) return
      failed = true
      hidePlayButton()
      clearWait()
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = t('重试', 'Retry')
      button.addEventListener('click', retry, { signal })
      const message = video
        ? t('视频加载或播放失败。', 'Could not load or play this video.')
        : t('动图加载失败。', 'Could not load this GIF.')
      showStatus(message, button)
    }

    function playMedia() {
      hidePlayButton()
      media.play().catch((error) => {
        if (signal.aborted || failed) return
        if (error.name !== 'AbortError' && (media.error || error.name === 'NotSupportedError')) {
          reportError()
          return
        }
        if (playButton && media.paused && !media.error) {
          playButton.hidden = false
          if (document.activeElement === media) playButton.focus({ preventScroll: true })
        }
        if (error.name === 'AbortError') return
        clearWait()
        showStatus(t('请点击视频上的播放按钮。', 'Press Play on the video.'))
      })
    }

    listen('error', reportError)
    if (video) {
      media.poster = media.dataset.poster
      listen('play', () => {
        hidePlayButton()
        clearStatus()
        waitForMedia()
      })
      listen('waiting', waitForMedia)
      listen('stalled', () => {
        if (media.readyState < media.HAVE_FUTURE_DATA) waitForMedia()
      })
      for (const event of ['playing', 'pause', 'ended']) listen(event, clearStatus)
      if (playButton) {
        playButton.addEventListener('click', playMedia, { signal })
        playButton.hidden = false
      }
    } else {
      listen('load', clearStatus)
      waitForMedia()
    }
    media.src = media.dataset.src
    if (video && playRequested) playMedia()

    return () => {
      events.abort()
      clearWait()
      if (video) {
        media.pause()
        media.removeAttribute('poster')
      }
      media.removeAttribute('src')
      if (video) media.load()
    }
  }

  function unloadMedia() {
    releaseMedia?.()
    releaseMedia = undefined
    panel.replaceChildren()
    selected = undefined
  }

  function selectMedia(link, playRequested) {
    const key = link.dataset.tourOpen
    unloadMedia()
    const template = tourDialog.querySelector(`template[data-tour-panel="${key}"]`)
    panel.append(document.importNode(template.content, true))
    title.textContent = template.dataset.title
    for (const group of groups) group.hidden = group.dataset.tourGroup !== template.dataset.tourGroup
    selected = key
    for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.tourSelect === key))
    if (!tourDialog.open) {
      closeMenus()
      returnFocus = link
      tourDialog.showModal()
    }
    releaseMedia = loadMedia(panel.firstElementChild, panel.querySelector('.tour-status'), playRequested, () => {
      selectMedia(link, true)
      tourDialog.querySelector('[data-tour-select][aria-pressed="true"]')?.focus({ preventScroll: true })
    })
  }

  function openTour(link, playRequested = false) {
    if (dialog.open) dialog.close()
    if (selected !== link.dataset.tourOpen) selectMedia(link, playRequested)
  }

  function closeTour() {
    unloadMedia()
    tourDialog.close()
    returnFocus?.focus({ preventScroll: true })
  }

  function dismissTour() {
    if (!tourDialog.open) return
    closeTour()
    if (history.state?.dshTour) history.back()
    else history.replaceState(history.state, '', location.pathname + location.search)
  }

  for (const link of links) {
    link.setAttribute('aria-haspopup', 'dialog')
    link.setAttribute('aria-controls', tourDialog.id)
    link.addEventListener('click', (e) => {
      if (!plainLinkClick(e)) return
      e.preventDefault()
      const hash = hashFor(link)
      if (!tourLinkForHash()) history.pushState({ ...history.state, dshTour: true, tourOrigin: location.hash }, '', hash)
      else if (location.hash !== hash) history.replaceState(history.state, '', hash)
      openTour(link, true)
    })
  }
  for (const choice of choices) choice.addEventListener('click', () => {
    const key = choice.dataset.tourSelect
    if (key === selected) return
    const link = links.find((item) => item.dataset.tourOpen === key)
    history.replaceState(history.state, '', hashFor(link))
    selectMedia(link, true)
  })
  on('#tour-player [data-tour-close]', dismissTour)
  tourDialog.addEventListener('cancel', (e) => {
    e.preventDefault()
    dismissTour()
  })
  tourDialog.addEventListener('click', (e) => {
    if (e.target !== tourDialog) return
    const rect = tourDialog.getBoundingClientRect()
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dismissTour()
  })
  function syncTourHash() {
    const link = tourLinkForHash()
    if (link) openTour(link)
    else if (tourDialog.open) closeTour()
  }
  syncTourHash()
  window.addEventListener('popstate', syncTourHash)
  window.addEventListener('hashchange', syncTourHash)
}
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
