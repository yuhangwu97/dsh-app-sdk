const box = document.querySelector('.plugin-finder')
const filter = box.querySelector('.plugin-filter')
const input = filter.querySelector('input')
const language = filter.querySelector('select')
const samples = box.querySelector('.plugin-options')
const results = box.querySelector('.plugin-results')
const status = box.querySelector('[role=status]')
const initial = status.textContent
const t = (zh, en) => document.documentElement.lang.startsWith('zh') ? zh : en
let catalog

function show() {
  const q = input.value.trim().toLowerCase()
  samples.hidden = !!q
  results.hidden = !q
  results.replaceChildren()
  if (!q) {
    status.textContent = initial
    return
  }
  if (!catalog) {
    status.textContent = t('正在读取插件目录…', 'Loading the plugin directory…')
    catalog = fetch(new URL('plugin-pins.json', import.meta.url))
      .then(response => {
        if (!response.ok) throw Error()
        return response.json()
      })
      .then(({ selectors }) => selectors.map(pin => ({ pin, name: pin.toLowerCase() })))
  }
  const request = catalog
  request.then(rows => {
    if (q !== input.value.trim().toLowerCase()) return
    const matches = rows.filter(row => row.name.includes(q))
    matches.sort((a, b) => a.name.indexOf(q) - b.name.indexOf(q) || a.pin.length - b.pin.length)
    const n = matches.length
    const shown = matches.slice(0, 8)
    status.textContent = n
      ? t(`找到 ${n} 个来源，显示 ${shown.length} 个。选择后生成 ${language.selectedOptions[0].text} 项目。`,
          `Showing ${shown.length} of ${n} sources. Pick one for a ${language.selectedOptions[0].text} starter.`)
      : t('没有匹配的来源。试试 calc 或 text。', 'No matches. Try calc or text.')
    for (const { pin } of shown) {
      const link = document.createElement('a')
      const code = document.createElement('code')
      code.textContent = pin
      link.href = document.documentElement.dataset.home + 'preview/connect/?client=' +
        encodeURIComponent(language.value) + '#' + encodeURIComponent(pin)
      link.append(code, samples.querySelector('svg').cloneNode(true))
      results.append(link)
    }
  }).catch(() => {
    if (catalog !== request) return
    catalog = undefined
    if (!input.value.trim()) return
    samples.hidden = false
    status.textContent = t('目录暂时不可用，仍可选择下方示例。', 'Directory unavailable. Choose a sample below.')
  })
}

function selectLanguage() {
  for (const a of samples.querySelectorAll('a')) a.search = '?client=' + language.value
  show()
}
filter.hidden = false
input.addEventListener('input', show)
language.addEventListener('change', selectLanguage)
selectLanguage()
