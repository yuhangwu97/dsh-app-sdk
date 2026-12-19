type Outcome =
  | {
      ok: true
      code: 'PASS'
      toolCount: number
      verifiedTools: string[]
      contextChecks: number
    }
  | {
      ok: false
      code: string
    }

export type Evidence = { index: number } & (
  | ({ id: string; package: string; version: string } & Outcome)
  | { ok: false; code: 'INVALID_MANIFEST' }
)

export type Listing = {
  package: string
  version: string
  catalog?: {
    id: string
    package: string
    version: string
    tools: string[]
    summary: string
    profile: 'sdk-minimal'
  }
  market?:
    | {
        package: string
        version: string
        source: 'npm' | 'git'
        title: string
        summary: string
        category?: string
        catalogId: string | null
        keywords: string
        compatible: boolean
        selector: string | null
        unavailableReason?: 'git' | 'custom-registry' | 'incompatible' | 'invalid-package'
      }
    | {
        package: string
        title: string
        version: 'HEAD'
        source: 'github'
        summary: string
        category?: string
        keywords: string
        selector: string | null
        repository: string
      }
  check?: Evidence
}

export interface Directory {
  items: Listing[]
  indexed: number
  report?: {
    schemaVersion: 1
    sdk: string
    node: string
    platform: string
    arch: string
    client: string
    runtime: string
    profile: 'sdk-minimal'
    ok: boolean
    plugins: Evidence[]
    combined: Outcome
  }
}

// Keep the page self-contained. Only these two fixed blocks can execute or
// style the document. Untrusted JSON stays in an inert script data block.
export function renderPage(data: Directory, digest: (value: string) => string, pages = false) {
  // Only the site build opts in. Neither the CLI nor a listing supplies a URL.
  const root = pages === true ? ',"/dsh-app-sdk/"' : ''
  const script = '(' + mount.toString() + ')(' + directorySelector.toString() + root + ')'
  const payload = JSON.stringify(data).replaceAll('<', '\\u003c')
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest(script)}'; style-src 'sha256-${digest(styles)}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Plugin directory · DSH App SDK</title>
<style>${styles}</style></head>
<body>
<header><div><strong><svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M0 5L8 1L18 6L10 10ZM0 11L10 16L24 9V14L10 21L0 16ZM13 22V19L24 14V17Z" fill="currentColor"/></svg> DSH App SDK</strong><span id="local"></span><button id="language"></button></div></header>
<main>
<h1 id="heading"></h1>
<section id="overview"></section>
<div id="filters">
<label><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M12 12L18 18"/></svg><input id="query" type="search" autocomplete="off" maxlength="240"></label>
<select id="source"></select><select id="category"></select><select id="status"></select>
</div>
<div id="workspace">
<section id="results">
<div class="bar"><strong id="total" aria-live="polite"></strong><button id="reset"></button></div>
<div id="items"></div>
<nav><button id="prev"></button><span id="page"></span><button id="next"></button></nav>
</section>
<aside id="panel" tabindex="-1"></aside>
</div>
</main>
<noscript>Enable JavaScript to browse this local directory. 请启用 JavaScript 浏览本地目录。</noscript>
<script id="data" type="application/json">${payload}</script>
<script>${script}</script>
</body></html>`
}
const styles = `
:root{color-scheme:light;--ink:#182b35;--text:#51626d;--line:#dce5e9;--accent:#036459;--soft:#eaf6f0;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;color:var(--ink);background:white}
*{box-sizing:border-box}
body,h1,h2,h3,p{margin:0}
button,input,select{color:inherit;font:inherit}
button,select{cursor:pointer}
button{background:none;border:none;padding:5px 10px;color:var(--accent);font-weight:560;border-radius:6px}
button:hover:not(:disabled){background:var(--soft)}
button:disabled{cursor:default;color:#8c999e}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
header{border-bottom:1px solid var(--line)}
header div,main{max-width:1352px;padding:0 4vw;margin:auto}
header div,header strong,.bar,nav,#overview,.switch,.command{display:flex;align-items:center;gap:12px}
header div{height:66px}
header strong{font-size:18px;letter-spacing:-.4px;margin-right:auto}
header svg{color:var(--accent)}
#preview,.starter{color:var(--accent);font-weight:600;text-decoration:none}
#preview{font-size:14px}
#preview:hover{text-decoration:underline;text-underline-offset:4px}
.starter{display:inline-flex;align-items:center;justify-content:center;gap:18px;border-radius:8px;background:var(--accent);color:white;padding:10px 16px;margin:4px 0 10px;font-size:14px}
.starter::after{content:"→"}
.starter:hover{background:#014d45}
#local,.sub,nav,#overview,.origin{color:var(--text);font-size:13px}
#local::before,.badge::before{display:inline-block;vertical-align:2px;content:"";width:7px;height:7px;border-radius:50%;background:currentColor;margin-right:6px}
#local::before{background:#0f9470}
main{padding-bottom:70px}
h1{margin:32px 0 3px;line-height:1.3;letter-spacing:-1px;font-size:clamp(26px,3vw,34px)}
#overview{flex-wrap:wrap;gap:4px 24px;font-size:14px;font-variant-numeric:tabular-nums}
#overview button{text-align:left;padding:0;text-decoration:underline;text-underline-offset:4px}
#filters{display:grid;grid-template-columns:minmax(180px,1fr) auto auto auto;gap:12px;margin:24px 0 20px}
label{position:relative;min-width:0}
label svg{position:absolute;left:15px;top:13px;color:var(--text)}
input,select{background:white;height:46px;border:1px solid #bdcdd3;border-radius:8px;padding:0 10px;min-width:0}
select{max-width:170px}
input{width:100%;padding-left:46px}
#workspace{display:grid;grid-template-columns:55fr 45fr;align-items:start;border-top:1px solid var(--line)}
#results,#panel{min-width:0}
#results{padding-right:22px}
.bar,nav{justify-content:space-between;min-height:50px;font-size:14px}
.row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;text-align:left;gap:8px;width:100%;padding:14px 12px;border-top:1px solid var(--line);border-radius:0;color:var(--ink);font-weight:400}
.row[aria-pressed=true]{box-shadow:inset 3px 0 var(--accent);background:var(--soft)}
.row strong,.sub{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row strong{font-size:16px}
.row span{min-width:0}
.badge{color:var(--text);font-weight:550;font-size:13px}
.badge.verified{color:#007456}
.badge.failed{color:#b72e18}
.badge.registered{color:#2663a1}
nav{border-top:1px solid var(--line)}
#panel{position:sticky;top:0;border-left:1px solid var(--line);padding:20px 0 20px 28px;overflow-wrap:anywhere}
#panel:focus{outline:none}
#panel h2{margin:4px 0 0;font-size:25px;line-height:1.3;letter-spacing:-.5px}
#panel h3{margin:18px 0 8px;padding-top:16px;border-top:1px solid var(--line);font-size:15px}
#panel p{color:var(--text);font-size:14px;margin:7px 0}
.origin{color:var(--accent);font-weight:600}
code,.sub{font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
.switch{flex-wrap:wrap;gap:4px;font-size:13px;margin-bottom:10px}
.command code{min-width:0;overflow-wrap:anywhere}
#panel .review{border-left:3px solid #ba7b23;padding-left:10px;color:#714a10}
.switch button[aria-pressed=true]{background:var(--soft)}
.command{background:#152f33;color:#f2faf9;border-radius:8px;padding:12px;justify-content:space-between}
.command button{background:#2d494c;color:white;font-size:13px;flex:none}
.command button:hover:not(:disabled){background:#406267}
#panel .hint{font-size:13px}
.back{display:none}
@media(max-width:820px){
#filters{grid-template-columns:1fr 1fr;gap:8px}
label{grid-column:span 2}
select{max-width:none}
#category:not([hidden]) + #status{grid-column:span 2}
#workspace{display:block}
#results{padding:0}
#panel{position:static;padding:12px 0;border:none}
#panel,.detail #results{display:none}
.detail #panel,.back{display:block}
.back{margin-bottom:10px}
#local{display:none}
.starter{width:100%}
}
@media(max-width:520px){
header div{height:auto;min-height:66px;flex-wrap:wrap;gap:4px;padding-block:10px}
#preview{order:1;width:100%;padding-block:4px}
}
`
// Both functions are serialized for the standalone HTML and must not close over module bindings.
export function directorySelector(item: Listing) {
  // Use only the normalized source selector produced by the SDK. Never turn a
  // display name, repository URL, report or third-party command into shell text.
  if (item.catalog) return item.catalog.package + '@' + item.catalog.version
  const market = item.market
  if (!market?.selector || !/^[A-Za-z0-9@][\p{L}\p{N}_.@~+:/-]*$/u.test(market.selector))
    return null
  if (market.source === 'github')
    return market.selector.startsWith('github:') ? market.selector : null
  return market.source === 'npm' &&
    market.compatible &&
    market.selector === market.package + '@' + market.version
    ? market.selector
    : null
}

function mount(selector: typeof directorySelector, siteRoot = '') {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const { items, indexed, report }: Directory = JSON.parse(get('data').textContent!)
  const input = get<HTMLInputElement>('query')
  const source = get<HTMLSelectElement>('source')
  const status = get<HTMLSelectElement>('status')
  const category = get<HTMLSelectElement>('category')
  const categories = [
    ...new Set(items.flatMap(({ market }) => (market?.category ? [market.category] : []))),
  ].sort()
  category.hidden = !categories.length
  const list = get('items')
  const panel = get('panel')
  const workspace = get('workspace')
  let chinese: boolean
  if (siteRoot) {
    const language = new URLSearchParams(location.search).get('lang')
    chinese =
      language === 'en' || language === 'zh'
        ? language === 'zh'
        : !document.referrer.startsWith(location.origin + siteRoot + 'en/')
  } else {
    chinese = navigator.language.startsWith('zh')
  }
  const t = (en: string, zh: string) => (chinese ? zh : en)
  const previewPath = () => siteRoot + t('en/preview/', 'preview/')
  const preview = siteRoot ? document.createElement('a') : null
  if (preview) {
    preview.id = 'preview'
    get('local').replaceWith(preview)
  }
  const number = (value: number) => value.toLocaleString(chinese ? 'zh-CN' : 'en-US')
  const size = 10
  let page = 0
  let selected: Listing | undefined
  let filtered: Listing[] = []

  function element(tag: string, text: string, style = '') {
    const node = document.createElement(tag)
    node.textContent = text
    if (style) node.className = style
    return node
  }

  function evidence(row?: Evidence) {
    if (!row) return 'unknown'
    if (!row.ok) return 'failed'
    return row.contextChecks || row.verifiedTools.length ? 'verified' : 'registered'
  }
  function label(kind: ReturnType<typeof evidence>) {
    return {
      verified: t('Probe passed', '探针通过'),
      registered: t('Registered only', '仅注册'),
      unknown: t('Untested', '未测试'),
      failed: t('Failed', '未通过'),
    }[kind]
  }
  function name(item: Listing) {
    if (item.catalog) return item.catalog.id
    if (item.check && 'id' in item.check) return item.check.id
    return item.market?.title || item.package
  }

  function identifier(item: Listing) {
    return item.market?.source === 'github'
      ? item.market.repository
      : item.package + '@' + item.version
  }

  function unavailable(item: Listing) {
    const market = item.market
    if (!market) return t('This report contains no install source.', '这条报告未提供安装来源。')
    if (market.source === 'github')
      return t('Review this repository path manually.', '请手动核对该仓库的目录路径。')
    if (market.unavailableReason === 'custom-registry')
      return t(
        'This release requires a custom registry. Check the original index.',
        '此版本指定了其他 npm 源，请核查原始索引。',
      )
    if (market.unavailableReason === 'git')
      return t(
        'Use the Git source and pinned commit from the original DSH index.',
        '请在原始 DSH 索引中核对 Git 来源与提交版本。',
      )
    if (!market.compatible)
      return t(
        'No recommended release matches this DSH version.',
        '当前 DSH 版本没有匹配的推荐版本。',
      )
    return t('No supported install source.', '暂无支持的安装来源。')
  }

  function commands(item: Listing) {
    const target = selector(item)
    panel.append(element('h3', t('Use in your project', '项目接入')))
    if (!target) {
      panel.append(element('p', t('Browse only. ', '仅浏览。') + unavailable(item)))
      return
    }
    if (preview) {
      const starter = document.createElement('a')
      starter.className = 'starter'
      starter.textContent = t('Get starter project', '生成示例项目')
      starter.href = previewPath() + 'connect/#' + encodeURIComponent(target)
      panel.append(starter)
    }
    const prefix = 'npx --no-install dsh-app plugins '
    const install = prefix + 'install ' + target
    const guide = t(
      'Run in your npm project with the SDK installed.',
      '在已安装 SDK 的 npm 项目中运行。',
    )
    const choices = [
      [t('Preview', '预演'), install + ' --dry-run', guide],
      [t('Install', '安装'), install + (item.catalog ? '' : ' --trust'), guide],
      [
        t('Tools', '工具列表'),
        prefix + 'tools',
        t('Check registered tools after installation.', '安装后查看已注册的工具。'),
      ],
    ]
    if (item.catalog) {
      choices.push([
        t('Report', '检测'),
        prefix + 'report plugins.json --json > compatibility.json',
        t(
          'Review plugins.json before running. Probes execute plugin code and replace compatibility.json.',
          '先审查 plugins.json。检测将执行插件代码并覆盖 compatibility.json。',
        ),
      ])
    } else {
      const github = item.market?.source === 'github'
      panel.append(
        element(
          'p',
          t(
            'Community listing without certification. Review the source before using --trust, which runs third-party code.',
            '社区条目未经认证。请先审查源码，--trust 会运行第三方代码。',
          ) +
            (github
              ? t(
                  ' HEAD can change. Use the selector with the full commit SHA returned by Preview.',
                  ' HEAD 可能变化。安装时建议使用预演返回的含完整提交号的仓库参数。',
                )
              : ''),
          'review',
        ),
      )
    }
    const tabs = element('div', '', 'switch')
    const block = element('div', '', 'command')
    const value = element('code', '')
    const copy = element('button', t('Copy', '复制'))
    const hint = element('p', '', 'hint')
    hint.setAttribute('role', 'status')
    copy.onclick = async () => {
      const command = value.textContent!
      try {
        await navigator.clipboard.writeText(command)
        if (command === value.textContent) hint.textContent = t('Copied to clipboard', '命令已复制')
      } catch {
        const range = document.createRange()
        range.selectNodeContents(value)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        hint.textContent = t('Press Ctrl+C or ⌘C to copy', '按 Ctrl+C 或 ⌘C 复制')
      }
    }
    for (const [key, command, instructions] of choices) {
      const button = element('button', key)
      button.onclick = () => {
        for (const child of tabs.children)
          child.setAttribute('aria-pressed', String(child === button))
        value.textContent = command
        hint.textContent = instructions
      }
      tabs.append(button)
    }
    tabs.querySelector('button')!.click()
    block.append(value, copy)
    panel.append(tabs, block, hint)
  }

  function details(item?: Listing) {
    panel.replaceChildren()
    panel.hidden = !item
    if (!item) return
    const { catalog, market, check } = item
    const back = element('button', t('← Results', '← 返回列表'), 'back')
    back.onclick = () => {
      workspace.classList.remove('detail')
      list.querySelector<HTMLElement>('[aria-pressed=true]')?.focus()
    }
    const origin = [
      catalog && t('SDK catalog', 'SDK 内置'),
      market &&
        (catalog
          ? t('Market pin matches', '市场同名同版本')
          : t('Market', '市场') + ' · ' + (market.source === 'github' ? 'GitHub' : market.source)),
      !catalog && check && t('Local report', '本地报告'),
    ]
      .filter(Boolean)
      .join('  /  ')
    panel.append(
      back,
      element('div', origin, 'origin'),
      element('h2', name(item)),
      element('code', identifier(item)),
    )
    if (catalog) {
      const [en, zh] = catalog.summary.split(' · ')
      panel.append(
        element('p', t(en, zh || en)),
        element('code', catalog.tools.join(', ') || t('Conversation context', '会话上下文')),
      )
    } else if (market) {
      panel.append(element('p', market.summary), element('code', market.category || ''))
    }
    commands(item)
    panel.append(element('h3', t('Local compatibility', '本地兼容性')))
    if (!check) {
      panel.append(
        element(
          'p',
          t(
            'No report for this entry. A matching name and version alone cannot establish compatibility.',
            '暂无该条目的检测报告。仅凭名称和版本匹配无法判断兼容性。',
          ),
        ),
      )
      return
    }
    panel.append(element('span', label(evidence(check)), 'badge ' + evidence(check)))
    if (check.ok) {
      const signals = [
        t('Registered tools ', '注册工具 ') + check.toolCount,
        check.contextChecks && t('Context passed', '上下文通过'),
        ...check.verifiedTools,
      ]
      panel.append(element('p', signals.filter(Boolean).join(' · ')))
    } else panel.append(element('p', check.code))
    if (report) {
      panel.append(
        element(
          'p',
          t('Combined check', '组合检测') +
            ' (' +
            report.plugins.length +
            ') · ' +
            report.combined.code,
        ),
        element(
          'p',
          'SDK ' +
            report.sdk +
            ' · DSH ' +
            report.runtime +
            ' · Client ' +
            report.client +
            ' · ' +
            report.profile +
            ' · Node ' +
            report.node +
            ' · ' +
            report.platform +
            ' ' +
            report.arch,
          'hint',
        ),
        element(
          'p',
          t(
            'Imported report for this manifest and environment only. It does not certify package safety.',
            '结果来自导入的报告，仅适用于所测清单和环境，不代表包安全认证。',
          ),
          'hint',
        ),
      )
    }
  }

  function draw() {
    const pages = Math.max(1, Math.ceil(filtered.length / size))
    const rows = filtered.slice(page * size, (page + 1) * size)
    if (!selected || !rows.includes(selected)) selected = rows[0]
    get('total').textContent = number(filtered.length) + t(' results', ' 条结果')
    get('page').textContent = number(page + 1) + ' / ' + number(pages)
    get<HTMLButtonElement>('prev').disabled = page === 0
    get<HTMLButtonElement>('next').disabled = page === pages - 1
    list.replaceChildren()
    if (!rows.length)
      list.append(
        element(
          'p',
          t(
            'No results. Try another search or reset filters.',
            '暂无结果，请调整关键词或重置筛选。',
          ),
        ),
      )
    for (const item of rows) {
      const button = element('button', '', 'row')
      const info = element('span', '')
      const kind = evidence(item.check)
      info.append(element('strong', name(item)), element('span', identifier(item), 'sub'))
      button.append(info, element('span', label(kind), 'badge ' + kind))
      button.setAttribute('aria-pressed', String(selected === item))
      button.onclick = () => {
        selected = item
        for (const child of list.children)
          child.setAttribute('aria-pressed', String(child === button))
        details(item)
        workspace.classList.add('detail')
        if (matchMedia('(max-width:820px)').matches) panel.focus()
      }
      list.append(button)
    }
    details(selected)
  }

  const search = new Map(
    items.map((item) => [
      item,
      [
        item.package,
        item.version,
        item.catalog?.id,
        item.catalog?.summary,
        ...(item.catalog?.tools ?? []),
        item.market?.title,
        item.market?.summary,
        item.market?.category,
        item.market?.keywords,
        item.market?.selector,
        identifier(item),
        name(item),
        item.check?.code,
      ]
        .join(' ')
        .toLowerCase(),
    ]),
  )
  function filter() {
    workspace.classList.remove('detail')
    const terms = input.value.trim().toLowerCase().split(/\s+/)
    filtered = items.filter(
      (item) =>
        (!status.value || status.value === evidence(item.check)) &&
        (!category.value || category.value === item.market?.category) &&
        (!source.value ||
          (source.value === 'sdk' && item.catalog) ||
          (source.value === 'market' && item.market) ||
          (source.value === 'npm' && item.market?.source === 'npm') ||
          (source.value === 'github' && item.market?.source === 'github') ||
          (source.value === 'commands' && !!selector(item)) ||
          (source.value === 'browse' && !selector(item)) ||
          (source.value === 'report' && item.check)) &&
        terms.every((term) => search.get(item)!.includes(term)),
    )
    page = 0
    selected = undefined
    draw()
  }
  function options(node: HTMLSelectElement, entries: string[][]) {
    const previous = node.value
    node.replaceChildren(...entries.map(([key, text]) => new Option(text, key)))
    node.value = previous
    node.setAttribute('aria-label', entries[0][1])
  }
  function translate() {
    document.documentElement.lang = t('en', 'zh-CN')
    get('language').textContent = t('中文', 'English')
    const heading = t('Plugin directory', '插件目录')
    get('heading').textContent = heading
    if (preview) {
      document.title = heading + ' · DSH App SDK'
      preview.href = previewPath()
      preview.textContent = t('← Playground', '← 在线演练')
    } else get('local').textContent = t('Offline', '离线浏览')
    const overview = get('overview')
    overview.replaceChildren(
      element(
        'span',
        t('SDK catalog ', 'SDK 内置 ') + number(items.filter((i) => i.catalog).length),
      ),
    )
    if (indexed) overview.append(element('span', t('Market ', '市场索引 ') + number(indexed)))
    if (report) {
      const count = report.plugins.length
      const tested = report.plugins.filter((p) => p.ok).length
      const view = element(
        'button',
        t('Standalone ', '独立检测 ') +
          tested +
          '/' +
          count +
          ' · ' +
          t('Combined ', '组合 ') +
          report.combined.code,
      )
      view.onclick = () => {
        input.value = ''
        source.value = 'report'
        status.value = category.value = ''
        filter()
      }
      overview.append(view)
      const invalid = report.plugins.filter((p) => !('id' in p)).map((p) => p.index + 1)
      if (invalid.length)
        overview.append(
          element('span', t('Invalid manifest rows ', '无效清单行 ') + invalid.join(', ')),
        )
    }
    input.placeholder = t('Search package, tool or keyword', '搜索包名、工具或关键词')
    input.setAttribute('aria-label', input.placeholder)
    options(source, [
      ['', t('All sources', '全部来源')],
      ['sdk', t('SDK catalog', 'SDK 内置')],
      ...(indexed
        ? [
            ['market', t('Market', '市场索引')],
            ...(items.some((i) => i.market?.source === 'npm') ? [['npm', 'npm']] : []),
            ...(items.some((i) => i.market?.source === 'github') ? [['github', 'GitHub']] : []),
            ['commands', t('With commands', '有接入命令')],
            ['browse', t('Browse only', '仅浏览')],
          ]
        : []),
      ...(report ? [['report', t('Local report', '本地报告')]] : []),
    ])
    options(category, [['', t('All categories', '全部分类')], ...categories.map((k) => [k, k])])
    const kinds = ['verified', 'registered', 'failed', 'unknown'] as const
    options(status, [['', t('All checks', '全部状态')], ...kinds.map((k) => [k, label(k)])])
    get('prev').textContent = t('← Previous', '← 上一页')
    get('next').textContent = t('Next →', '下一页 →')
    get('reset').textContent = t('Reset filters', '重置筛选')
    draw()
  }
  input.oninput = source.onchange = status.onchange = category.onchange = filter
  get('language').onclick = () => {
    chinese = !chinese
    translate()
  }
  function move(delta: number) {
    page += delta
    draw()
    get('results').scrollIntoView()
    list.querySelector('button')?.focus({ preventScroll: true })
  }
  get('prev').onclick = () => move(-1)
  get('next').onclick = () => move(1)
  get('reset').onclick = () => {
    input.value = source.value = status.value = category.value = ''
    filter()
    input.focus()
  }
  filtered = items
  translate()
}
