import { saveProject } from './project.js'
import { clients, starterFiles } from './assets/starter.js'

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

function mount({ selectors, settings }, { calls }, lock, templates) {
  const requested = new URL(location.href).searchParams.get('client')
  let target = Object.hasOwn(clients, requested) ? requested : 'node'
  const radios = document.querySelectorAll('[name=client]')
  for (const option of radios) {
    option.checked = option.value === target
    option.addEventListener('change', () => {
      if (!option.checked) return
      target = option.value
      const url = new URL(location.href)
      url.searchParams.set('client', target)
      history.replaceState(null, '', url)
      active = clients[target].file
      $('#files nav').replaceChildren()
      render()
    })
  }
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
  let active = clients[target].file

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
    $('.locale').search = '?client=' + target
    const client = clients[target]
    $('#kit-runtime').textContent =
      client.required + (target === 'node' ? '' : ' + Node.js 24.22.3+/26.13.1+ · DSH (host 22+)') + ' · ' + client.file
    $('#kit-language').textContent = client.label
    $('#check-link').search = '?client=' + target
    for (const a of document.querySelectorAll('[data-sample]')) {
      if (a.dataset.sample === selector) a.setAttribute('aria-current', 'true')
      else a.removeAttribute('aria-current')
    }
    $('#proof').textContent = record
      ? t('有历史回执', 'Historical receipt')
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
          target,
          templates,
          sample: record,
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
      'npm run verify -- --trust' + (needsCommit ? ' SHA' : '') + (tool ? ' --call' : '')
    $('#fast-path').hidden = needsCommit
    if (needsCommit) $('#manual-steps').open = true
    $('#fast-cmd').textContent = $('#setup-cmd').textContent.replace('run verify', 'run quickstart')
    $('#trust-hint').textContent =
      (needsCommit
        ? t(
            '将 SHA 替换为预演中已审查的 40 位提交号。',
            'Replace SHA with the 40-character commit you reviewed. ',
          )
        : '') +
      t(
        '审查来源与依赖后，在受限环境执行。此命令安装并发现工具。带 --call 时还会实际调用所选工具，执行前请核对权限和参数。',
        'Review the source and dependencies first. Install and discover tools in a restricted environment. With --call the command invokes the selected tool. Check permissions and arguments beforehand.',
      )
    $('#call-hint').textContent = context
      ? t(
          '请检查报告中的 contextChecked，工具列表应为空。',
          'Check contextChecked in the report. Expect an empty tool list.',
        )
      : tool
        ? t(
            '以下为安装后的独立调用命令。上一步已调用过工具，写入类操作请勿重复执行。',
            'Run this independently after setup. The previous step already called the tool. Avoid duplicating writes.',
          )
        : t(
            '根据 npm start 返回的工具定义编辑 args.json，将 TOOL 换成实际工具名。',
            'Use the schema from npm start to edit args.json. Replace TOOL with a registered tool name.',
          )
    $('#call-block').hidden = context
    $('#call-cmd').textContent = client.command + ' call ' + (tool || 'TOOL') + ' args.json'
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
  // The player shares the URL fragment with the plugin selector. Returning
  // from a tour must not reset edited arguments or the current file preview.
  let currentPinHash
  function route() {
    const inTour = location.hash === '#tour' || location.hash === '#tour-gif'
    const pinHash = inTour ? history.state?.tourOrigin || '' : location.hash
    if (pinHash === currentPinHash) return
    currentPinHash = pinHash
    let value = ''
    if (!pinHash) value = calls[0].selector
    else if (pinHash.length < 13000) {
      try {
        value = decodeURIComponent(pinHash.slice(1))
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
    active = clients[target].file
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
    if (!sha || /^[a-f\d]{40}$/i.test(sha)) {
      currentPinHash = hash(selected())
      history.replaceState(null, '', currentPinHash)
    }
  }
  method.oninput = args.oninput = render
  $('#reset-kit').onclick = reset
  view.onclick = () => {
    view.setAttribute('aria-expanded', String(files.hidden))
    showFiles()
  }
  save.onclick = () => {
    if (!contents) return
    saveProject(target === 'node' ? 'dsh-plugin-starter' : 'dsh-plugin-' + target, contents)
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
  const [pins, receipts, lock, templates] = await Promise.all([
    read('./plugin-pins.json'),
    read('./community-checks.json'),
    read('./starter-' + version + '.lock.json'),
    read('./plugin-clients.json'),
  ])
  if (lock.packages['node_modules/@yuhangwu97/dsh-app-sdk'].version !== version)
    throw Error('Wrong SDK version')
  mount(pins, receipts, JSON.stringify(lock, null, 2) + '\n', templates)
} catch {
  $('#loading').textContent = t(
    '清单加载失败，请刷新页面重试。',
    'Unable to read the catalog. Reload to retry.',
  )
}
