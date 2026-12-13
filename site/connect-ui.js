import { strToU8, zipSync } from 'fflate'
import { starterFiles } from './assets/starter.js'

const lang = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en'
const t = (zh, en) => (lang === 'zh' ? zh : en)
const version = document.documentElement.dataset.version.slice(1)
const $ = (selector) => document.querySelector(selector)
const hash = (selector) => '#' + encodeURIComponent(selector)
const read = async (path) => {
  const r = await fetch(new URL(path, import.meta.url))
  if (!r.ok) throw Error('Cannot load ' + path)
  return r.json()
}

function mount({ selectors, settings }, { calls }, lock) {
  const known = new Set(selectors)
  const samples = new Map(calls.map((item) => [item.selector, item]))
  const commit = $('#commit')
  const method = $('#method')
  const args = $('#arguments')
  const search = $('#find-pin')
  const hits = $('.pin-hits')
  const files = $('#files')
  const view = $('#view-kit')
  const save = $('#save-kit')
  let source, github, record, contents
  let active = 'plugin.json'

  function filter() {
    const q = search.value.trim().toLowerCase()
    hits.hidden = !q
    $('.sample-options').hidden = !!q
    hits.replaceChildren()
    if (!q) return
    const matches = selectors.filter((pin) => pin.toLowerCase().includes(q))
    const label = document.createElement('div')
    label.className = 'pin-label'
    label.textContent = t(
      `共 ${matches.length} 条，最多显示 8 条`,
      `${matches.length} matches · up to 8 shown`,
    )
    hits.append(label)
    for (const pin of matches.slice(0, 8)) {
      const a = document.createElement('a')
      a.href = hash(pin)
      a.textContent = pin
      hits.append(a)
    }
  }
  function showFiles() {
    files.hidden = !contents || view.getAttribute('aria-expanded') !== 'true'
    if (files.hidden) return
    const tabs = $('#files nav')
    if (!tabs.childElementCount) {
      for (const name of Object.keys(contents)) {
        const button = document.createElement('button')
        button.textContent = name
        button.onclick = () => {
          active = name
          showFiles()
        }
        tabs.append(button)
      }
    }
    for (const btn of tabs.children) btn.setAttribute('aria-pressed', String(btn.textContent === active))
    $('#files .snippet span').textContent = active
    $('#files code').textContent = contents[active]
    $('#files pre').scrollTop = 0
  }
  const selected = () =>
    github && commit.value.trim() ? source + '#' + commit.value.trim().toLowerCase() : source
  function render() {
    const selector = selected()
    const tool = method.value.trim()
    const needsCommit = github && selector === source
    const invalidCommit = github && !needsCommit && !/^[a-f\d]{40}$/i.test(commit.value.trim())
    const context = !!settings[source]?.contextIncludes
    $('#kit-note').textContent = ''
    $('#kit-error').textContent = ''
    const fragment = hash(invalidCommit ? source : selector)
    $('.locale').hash = fragment
    for (const a of document.querySelectorAll('[data-sample]')) {
      if (a.dataset.sample === selector) a.setAttribute('aria-current', 'true')
      else a.removeAttribute('aria-current')
    }
    $('#proof').textContent = record
      ? t('此版本有实测回执', 'Tested version')
      : t('待本机验证', 'Verify locally')
    if (github) {
      const sample = calls.find((c) => c.selector.startsWith(source + '#'))
      $('#use-sample').hidden = !sample || !!record
      if (sample) $('#use-sample').href = hash(sample.selector)
      const [owner, repo, ...path] = source.slice(7).split('/')
      const sha = !invalidCommit && commit.value.trim()
      $('#inspect').href =
        `https://github.com/${owner}/${repo}` +
        (sha ? '/tree/' + [sha, ...path].map(encodeURIComponent).join('/') : '')
    } else {
      const i = source.lastIndexOf('@')
      $('#inspect').href =
        'https://www.npmjs.com/package/' + source.slice(0, i) + '/v/' + source.slice(i + 1)
    }

    let error, input
    if (invalidCommit)
      error = t(
        '请填入完整的 40 位十六进制提交号，或留空。',
        'Use a full 40-character hexadecimal SHA or leave it blank.',
      )
    else if (tool && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(tool))
      error = t(
        '工具名以英文字母开头，只能包含字母、数字、下划线和连字符。',
        'Use a letter first, then letters, digits, underscores or hyphens.',
      )
    else {
      try {
        input = JSON.parse(args.value, (_, value) => {
          if (typeof value === 'number' && !Number.isFinite(value)) throw Error()
          return value
        })
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error()
        if (!tool && Object.keys(input).length)
          error = t('保存参数前请填写工具名。', 'Enter the tool name to save these arguments.')
      } catch {
        error = t('请填写有效的 JSON 对象，例如 {}。', 'Enter a valid JSON object such as {}.')
      }
    }

    contents = undefined
    if (!error) {
      try {
        contents = starterFiles({
          selector,
          lock,
          version,
          lang,
          ...settings[source],
          ...(tool ? { tool, args: input } : {}),
        })
      } catch {
        error = t(
          '请核对插件来源及参数大小，参数最多 64,000 字节。',
          'Check the source and keep arguments within 64,000 bytes.',
        )
      }
    }
    save.disabled = view.disabled = $('#local-steps').hidden = !!error
    $('#kit-error').textContent = error || ''
    showFiles()
    if (error) return
    $('#setup-cmd').textContent =
      'npm run setup -- --trust' + (needsCommit ? ' SHA' : '') + '\nnpm start'
    $('#trust-hint').textContent =
      (needsCommit
        ? t(
            '将 SHA 替换为预演中已审查的 40 位提交号。',
            'Replace SHA with the 40-character commit you reviewed. ',
          )
        : '') +
      t(
        '审查源码和依赖后再安装。安装和后续命令会运行第三方代码，请使用权限受限的环境。',
        'Review the source and dependencies before setup. Setup and subsequent commands run third-party code. Use a restricted environment.',
      )
    $('#call-hint').textContent = context
      ? t(
          '请检查 setup 输出的 contextChecked，工具列表应为空。',
          'Check contextChecked in setup output. Expect an empty tool list.',
        )
      : tool
        ? t(
            '核对 npm start 返回的工具名、参数定义和操作权限。',
            'Check the tool name, schema and permissions after npm start.',
          )
        : t(
            '根据 npm start 返回的工具定义编辑 args.json，将 TOOL 换成实际工具名。',
            'Use the schema from npm start to edit args.json. Replace TOOL with a registered tool name.',
          )
    $('#call-block').hidden = context
    $('#call-cmd').textContent = 'npm run call -- ' + (tool || 'TOOL') + ' args.json'
  }
  function reset() {
    record = samples.get(selected())
    method.value = record?.tool || ''
    args.value = JSON.stringify(record?.args || {}, null, 2)
    $('#historical').hidden = !record
    $('#historical').open = false
    $('#historical pre').textContent = record ? JSON.stringify(record, null, 2) : ''
    render()
  }
  function route() {
    let value = ''
    if (!location.hash) value = calls[0].selector
    else if (location.hash.length < 13000) {
      try {
        value = decodeURIComponent(location.hash.slice(1))
      } catch {}
    }
    const [pin, sha, ...extra] = value.split('#')
    const valid =
      known.has(pin) &&
      (sha === undefined || (pin.startsWith('github:') && !extra.length && /^[a-f\d]{40}$/i.test(sha)))
    search.value = ''
    filter()
    $('.bad-pin').hidden = valid
    $('.selection').hidden = !valid
    contents = undefined
    view.setAttribute('aria-expanded', 'false')
    save.disabled = true
    if (!valid) {
      $('.locale').hash = ''
      return
    }
    source = pin
    github = source.startsWith('github:')
    commit.value = sha || ''
    $('#pin-name').textContent = source
    $('#provider').textContent = github ? 'GitHub' : 'npm'
    $('#commit-row').hidden = !github
    $('#context-note').hidden = !settings[source]?.contextIncludes
    $('#argument-form').hidden = !$('#context-note').hidden
    active = 'plugin.json'
    reset()
  }
  search.oninput = filter
  hits.addEventListener('click', (e) => {
    const target = e.target.closest('a')
    if (target && location.hash === target.hash) {
      search.value = ''
      filter()
    }
  })
  commit.oninput = () => {
    if (record !== samples.get(selected())) reset()
    else render()
    const sha = commit.value.trim()
    if (!sha || /^[a-f\d]{40}$/i.test(sha)) history.replaceState(null, '', hash(selected()))
  }
  method.oninput = args.oninput = render
  $('#reset-kit').onclick = reset
  view.onclick = () => {
    view.setAttribute('aria-expanded', String(files.hidden))
    showFiles()
  }
  save.onclick = () => {
    if (!contents) return
    const archive = Object.fromEntries(
      Object.entries(contents).map(([key, value]) => ['dsh-plugin-starter/' + key, strToU8(value)]),
    )
    const url = URL.createObjectURL(new Blob([zipSync(archive)], { type: 'application/zip' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'dsh-plugin-starter.zip'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
    $('#kit-note').textContent = t(
      '已生成项目。解压后按下方步骤运行。',
      'Project generated. Extract it and follow the steps below.',
    )
  }
  window.addEventListener('hashchange', route)
  route()
  $('#loading').hidden = true
  $('.kit').hidden = false
}
try {
  const [pins, receipts, lock] = await Promise.all([
    read('./plugin-pins.json'),
    read('./community-checks.json'),
    read('./starter-' + version + '.lock.json'),
  ])
  if (lock.packages['node_modules/@yuhangwu97/dsh-app-sdk'].version !== version)
    throw Error('Wrong SDK version')
  mount(pins, receipts, JSON.stringify(lock, null, 2) + '\n')
} catch {
  $('#loading').textContent = t(
    '清单加载失败，请刷新页面重试。',
    'Unable to read the catalog. Reload to retry.',
  )
}
