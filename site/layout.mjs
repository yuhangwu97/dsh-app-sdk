const icons = {
  search: 'M20 20l-5-5M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  next: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  open: 'M6 18 18 6M7 6h11v11',
  play: 'M6 4v16l14-8z',
  moon: 'M20 14a9 9 0 1 1-10-11 9 9 0 0 0 10 11Z',
  close: 'M6 6l12 12M18 6 6 18',
  menu: 'M3 6h18M3 12h18M3 18h18',
  source: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  copy: 'M8 8h12v13H8zM4 16H3V3h12v1',
  doc: 'M5 3h10l4 4v14H5ZM14 3v6h5m-10 4h6m-6 4h6',
  order: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10M8 5l8 4',
  workflow: 'M2 9h6v6H2ZM16 2h6v6h-6ZM16 16h6v6h-6ZM8 12h4V5h4m-4 7v7h4',
  book: 'M2 4q5-2 10 1 5-3 10-1v15q-5-2-10 1-5-3-10-1ZM12 5v15',
  plug: 'm7 7 10 10 2-2-10-10zM8 9l-3 3q-2 3 1 6t6 1l3-3M7 17l-5 5m10-14 5-5m-1 9 5-5',
  check: 'm4 12 5 5 11-11',
  user: 'M5 21a7 7 0 0 1 14 0M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  download: 'M12 2v13m-5-5 5 5 5-5M4 16v5h16v-5',
  terminal: 'M3 4h18v16H3ZM7 9l3 3-3 3m6 0h4',
}
export const icon = (name) =>
  `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`
const githubMark =
  '<svg class="ic gh" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.49-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.34.66.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.96 0-.87.32-1.6.83-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.7 7.7 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.52.56.83 1.28.83 2.15 0 3.08-1.87 3.75-3.65 3.95.29.26.54.76.54 1.52l-.01 2.17c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"/></svg>'
export function renderShell({
  t,
  lang,
  base,
  home,
  other,
  origin,
  path,
  title,
  desc,
  body,
  esc,
  github,
  version,
  release,
}) {
  const links = [
    ['docs/quickstart/', t('文档', 'Docs')],
    ['articles/', t('技术文章', 'Articles')],
    ['preview/', t('开发预览', 'Preview')],
    ['docs/api/', t('接口参考', 'API')],
  ]
  const label = t('搜索文档', 'Search docs')
  const brand = `<a class="brand" href="${home}"><img src="${base}assets/icon.svg" width="34" height="34" alt="">DSH App SDK</a>`
  return `<!doctype html>
<html lang="${t('zh-CN', 'en')}" data-home="${home}" data-version="${version}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · DSH App SDK</title>
<meta name="description" content="${esc(desc)}">
<meta name="color-scheme" content="light dark">
<link rel="canonical" href="${origin + home + path}">
<link rel="alternate" hreflang="zh-CN" href="${origin + base + path}">
<link rel="alternate" hreflang="en" href="${origin + base + 'en/' + path}">
<meta property="og:title" content="${esc(title)} · DSH App SDK">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${origin + home + path}">
<link rel="icon" href="${base}assets/icon.svg">
<script>try{const theme=localStorage.getItem('dsh-app-theme');if(theme) document.documentElement.dataset.theme=theme}catch{}</script>
<link rel="stylesheet" href="${base}assets/site.css">
<script type="module" src="${base}assets/site.js"></script></head>
<body>
<a class="skip" href="#main">${t('跳到正文', 'Skip to content')}</a>
<header><div class="top wrap">
${brand}
<nav id="topnav">${links.map(([url, text]) => `<a href="${home + url}" ${path === url || (url === 'docs/quickstart/' && path.startsWith('docs/') && path !== 'docs/api/') || (['articles/', 'preview/'].includes(url) && path.startsWith(url)) ? 'aria-current="page"' : ''}>${text}</a>`).join('')}</nav>
<div class="actions"><button id="search" aria-label="${label}">${icon('search')}<span>${label}</span><kbd>⌘ K</kbd></button>
<a class="locale" href="${other + path}">${t('EN', '中')}</a>
<button id="theme" aria-label="${t('切换明暗主题', 'Toggle theme')}">${icon('moon')}</button>
<a href="${github}" aria-label="GitHub">${githubMark}</a>
<button class="mobile" id="menu" aria-label="${t('导航', 'Navigation')}" aria-controls="topnav" aria-expanded="false">${icon('menu')}</button></div>
</div></header>
${body}
<footer><div class="wrap">${brand}<span>${t('独立社区项目', 'Independent community project')}  ·  <a href="${github}/blob/main/LICENSE">MIT</a></span>
<nav><a href="${release}">GitHub ${version}</a><a href="${github}/issues">${t('反馈问题', 'Issues')}</a><a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness ${icon('open')}</a></nav></div></footer>
<dialog id="find" aria-label="${label}"><div class="find-box">${icon('search')}<input id="query" type="search" aria-label="${label}" placeholder="${t('搜索文档、文章和 API', 'Search docs, articles and APIs')}" maxlength="100" autocomplete="off"><button aria-label="${t('关闭', 'Close')}">${icon('close')}</button></div>
<div id="matches" aria-live="polite"></div></dialog>
</body></html>`
}

const buttons = (t, home) =>
  `<div class="buttons"><a class="btn primary" href="${home}docs/quickstart/">${t('快速开始', 'Quickstart')} ${icon('arrow')}</a><a class="btn" href="${home}preview/">${icon('play')}${t('体验开发预览', 'Try the preview')}</a></div>`

function demo(t, full = false) {
  const node = (key, img, label, value) =>
    `<div class="task" data-node="${key}"><span>${icon(img)} ${label}</span><strong>${value}</strong></div>`
  const wire = `<svg class="wire" viewBox="0 0 400 38" preserveAspectRatio="none" aria-hidden="true"><path d="M200 0V8Q200 19 190 19H110Q100 19 100 30V38M200 8Q200 19 210 19H290Q300 19 300 30V38"/><circle cx="200" cy="8" r="3"/></svg>`
  return `<section class="runner" aria-label="${t('工作流示例', 'Workflow example')}">
  <div class="window"><span>${icon('workflow')} ${t('售后助手', 'Support agent')}</span><span class="mono">SDK / DAG</span></div>
  <div class="graph">
  <div class="question">${icon('user')}<span id="prompt">${t('订单 A41 还能退货吗？', 'Can I still return order A41?')}</span></div>
  ${wire}<div class="branches">${node('policy', 'book', t('检索退货政策', 'Retrieve policy'), t('签收后 7 天内', '7-day return window'))}${node('delivery', 'order', t('查询订单', 'Look up order'), t('已签收 3 天', 'Delivered 3 days ago'))}</div>${wire}
  <div class="result" data-node="draft"><span class="tick">${icon('check')}</span><div><strong>${t('还可在 4 天内申请退货', '4 days left to request a return')}</strong><small>returns#p1 · v1</small></div></div>
  </div><div class="runbar"><span id="run-info" role="status">${t('本地示例 · 合成订单', 'Local example · synthetic data')}</span><button id="run">${icon('play')} ${full ? t('运行工作流', 'Run workflow') : t('运行示例', 'Run example')}</button></div></section>`
}
export function articleCard(c, item, i) {
  const { t, home } = c
  return `<a class="article-card c${i}" href="${home}articles/${item.id}/"><div class="art" aria-hidden="true">${illustration(i)}</div><span>${t(...item.topic)}${icon('arrow')}</span><h3>${t(...item.title)}</h3><p>${t(...item.blurb)}</p></a>`
}
function illustration(i) {
  const lines = Array.from({ length: 22 }, (_, j) => {
    const a = 18 + j * 4
    if (i === 0)
      return `<path d="M-10 ${a}H96Q120 ${a} 144 ${54 + j * 2}L200 ${83 - j * 2}Q220 ${a} 247 ${a}H410"/>`
    if (i === 1) return `<ellipse cx="200" cy="${19 + j * 4}" rx="${74 + j}" ry="20"/>`
    return `<path d="M-5 ${a}C123 ${a} 111 ${140 - j * 6} 200 ${140 - j * 6}S277 ${a} 405 ${a}"/>`
  }).join('')
  return `<svg viewBox="0 0 400 125" fill="none" stroke="currentColor" preserveAspectRatio="xMidYMid slice">${lines}</svg>`
}
export function readingList(c) {
  const { t, articles } = c
  return `<main class="wrap compact" id="main"><div class="intro"><span class="eyebrow">ENGINEERING / DSH</span><h1>${t('技术文章', 'Engineering notes')}</h1><p>${t('沿着一个具体问题读代码。每篇都配有可复现的操作、预期结果和故障排查方法。', 'Explore the code behind a concrete use case. Each guide includes commands, expected results and failure cases.')}</p></div><div class="article-grid">${articles.map((a, i) => articleCard(c, a, i)).join('')}</div></main>`
}

function enterprisePilot({ t, home, version, sourceVersion }) {
  return `<section class="wrap compact section" aria-labelledby="pilot-title">
  <div class="section-title"><h2 id="pilot-title">${t('从报销助手开始企业试点', 'Pilot an expense assistant')}</h2>
  <a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise pilot guide')} ${icon('arrow')}</a></div>
  <div class="pilot">
    <div><h3>${t('引用了正确的制度，金额就一定对吗？', 'Right policy, wrong amount?')}</h3>
    <p>${t('员工按时提交了一张 350 元的住宿发票。制度规定每晚最多报销 400 元。即使助手引用了正确条款，应用仍要核对实际支出。', 'An employee submits a ¥350 hotel receipt on time. The policy caps reimbursement at ¥400 per night. Even with the right citation, the app must check the actual expense.')}</p>
    <nav class="jump"><a href="${home}preview/pilots/">${t('行业试点与连接器','Industry pilots')} ${icon('arrow')}</a>
    <a href="${home}preview/quality/">${t('知识验收实验室','Knowledge test lab')} ${icon('arrow')}</a>
    <a href="${home}docs/answer-validation/">${t('查看校验规则', 'Check the answer')} ${icon('arrow')}</a>
    <a href="${home}docs/production-checks/">${t('负载与恢复实测', 'Load and recovery tests')} ${icon('arrow')}</a></nav></div>
    <div class="claim">
      <div><span>${t('制度上限', 'Policy limit')}</span><s>¥400</s><span>${t('拒绝', 'Rejected')}</span></div>
      <div><span>${t('实际支出', 'Actual expense')}</span><strong>¥350</strong><span>${t('通过', 'Accepted')}</span></div>
      <p>${t('合成示例使用源码', 'Synthetic example from source')} ${sourceVersion} · GitHub ${version}</p>
    </div>
  </div></section>`
}

const archiveName = (version) => 'yuhangwu97-dsh-app-sdk-' + version + '.tgz'

function installLabel({ t, version, npm }) {
  if (npm.published) return 'npm next · ' + npm.version
  const channel = version === 'v' + npm.version ? 'GitHub' : t('源码', 'Source')
  return channel + ' v' + npm.version + ' · npm ' + t('待发布', 'pending')
}

export function sdkInstall({ t, home, github, version, npm }) {
  const pkg = '@yuhangwu97/dsh-app-sdk'
  const pin = pkg + '@' + npm.version
  let instructions, commands, downloads = ''
  if (npm.published) {
    instructions = `<a href="https://www.npmjs.com/package/${pkg}/v/${npm.version}">${pin} ${icon('open')}</a> · ${t('已发布至 npm 的 next 标签。以下命令固定安装此版本。', 'Published on npm under the next tag. These commands pin this version.')}`
    commands = 'npm install --save-exact --ignore-scripts ' + pin + '\nnpx --no-install dsh-app console --demo'
  } else if (version === 'v' + npm.version) {
    const download = github + '/releases/download/' + version + '/'
    const file = archiveName(npm.version)
    instructions = `GitHub Releases · ${version} · ${t('npm 待发布。将安装包下载到项目目录，核对 SHA-256 后运行以下命令。', 'npm publication pending. Download the archive into your project, verify its SHA-256 and run these commands.')}`
    downloads = `<nav><a class="btn primary" href="${download + file}">${icon('download')}${t('下载 Node.js 安装包', 'Download Node.js SDK')} · TGZ</a>
    <a class="btn" href="${download}SHA256SUMS">SHA256SUMS ${icon('download')}</a></nav>`
    commands = 'npm install --ignore-scripts ./' + file + '\nnpx --no-install dsh-app console --demo'
  } else {
    instructions = `<a href="${github}/tree/${npm.sourceCommit}">${t('源码', 'Source')} v${npm.version} · ${npm.sourceCommit.slice(0, 7)}</a> · ${t('npm 待发布。安装包已通过本机验证。在新目录运行以下命令。', 'npm publication pending. The package passed local installation tests. Run these commands in a fresh directory.')}`
    commands = `git clone ${github}.git dsh-console
cd dsh-console
git switch --detach ${npm.sourceCommit}
npm ci --ignore-scripts
npm run build
node dist/cli.js console --demo`
  }
  return `<h2>${t('在本机启动企业管理控制台', 'Run the enterprise console locally')}</h2>
  <p>${instructions}</p>${downloads}
  <div class="snippet"><div><span>Node.js 24.9+</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>${commands}</code></pre></div>
  <p>${t('打开终端输出的本机地址，使用合成数据体验审批、预算和验收报告。', 'Open the printed loopback URL to explore approvals, budgets and reports with synthetic data.')} <a href="${home}docs/console/">${t('控制台接入指南', 'Console guide')}</a></p>`
}

export function landing(c) {
  const { t, home, base, articles } = c
  const routes = [
    [
      'terminal',
      'node-api',
      '多语言接入',
      'Multi-language SDKs',
      '用 TypeScript 嵌入，或从 Go、Python、Java 调用企业网关。',
      'Embed in TypeScript or call one gateway from Go, Python and Java.',
    ],
    [
      'book',
      'rag',
      '企业知识库',
      'Knowledge bases',
      '连接现有 Dify、RAGFlow 和内部检索服务，保留引用与权限。',
      'Keep existing Dify, RAGFlow and internal indexes with citations and access rules.',
    ],
    [
      'plug',
      'community',
      '插件与工具',
      'Plugins and tools',
      '复用 DSH 社区插件、MCP 工具和团队维护的 Skills。',
      'Reuse DSH plugins, MCP tools and your team’s Skills.',
    ],
    [
      'workflow',
      'durable',
      '工作流编排',
      'Workflows',
      '并行查询，等待人工审批，在服务重启后恢复流程。',
      'Run queries in parallel, pause for review and resume after a restart.',
    ],
  ]
  return `<main id="main">
  <section class="hero"><div class="wrap compact"><div class="pitch">
  <a class="tag" href="#install"><i></i>${installLabel(c)} ${icon('down')}</a>
  <h1>${t('企业级 AI Agent<br><em>应用开发框架</em>', 'AI agents for<br><em>enterprise apps</em>')}</h1>
  <p>${t('基于 DeepSeek Harness，复用现有知识库、业务接口和社区插件。你的应用决定谁能访问数据、哪些操作需要审批。', 'Build on DeepSeek Harness. Bring existing knowledge bases, APIs and community plugins into one workflow. Your app controls access and approvals.')}</p>
  ${buttons(t, home)}<small>TypeScript <b>·</b> Go <b>·</b> Python <b>·</b> Java</small>
  <nav class="jump"><a href="${home}docs/console/">${t('企业管理控制台','Enterprise console')} ${icon('arrow')}</a><a href="${home}docs/production/">${t('六项生产验收','Production checks')} ${icon('arrow')}</a><a href="${home}preview/acceptance/">${t('企业验收中心','Enterprise checks')} ${icon('arrow')}</a><a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise pilot guide')} ${icon('arrow')}</a><a href="${home}preview/deploy/">${t('私有化部署包','Private deployment kit')} ${icon('arrow')}</a></nav>
  </div>${demo(t)}</div></section>
  <section class="wrap compact downloads" id="install">${sdkInstall(c)}</section>
  <section class="wrap compact section"><div class="section-title"><h2>${t('接入已有系统', 'Connect your stack')}</h2><a href="${home}docs/integrations/">${t('集成示例', 'Integration example')} ${icon('arrow')}</a></div>
  <div class="routes">${routes.map(([iconName, id, zh, en, pz, pe]) => `<a href="${home}docs/${id}/">${icon(iconName)}<h3>${t(zh, en)}</h3><p>${t(pz, pe)}</p></a>`).join('')}</div></section>
  ${enterprisePilot(c)}
  <section class="wrap compact section"><div class="section-title"><h2>${t('技术文章', 'Engineering notes')}</h2><a href="${home}articles/">${t('浏览全部', 'Browse all')} ${icon('arrow')}</a></div>
  <div class="article-grid">${articles.map((a, i) => articleCard(c, a, i)).join('')}</div></section>
  <section class="wrap compact band"><div><h2>${t('探索 DSH 插件市场', 'Explore the DSH plugin directory')}</h2><p>${t('按来源、分类和检测状态筛选插件，下载可在本机运行的示例项目。', 'Filter plugins by source, category and check status, then download a local starter project.')}</p></div><a class="btn" href="${base}preview/plugins/">${t('浏览插件', 'Browse plugins')} ${icon('arrow')}</a></section>
  </main>`
}

export function preview(c) {
  const { t, base, home, version, release, receipts, esc, github, download } = c
  const assets = ['standard', 'expired', 'retry', 'denied']
  const cases = t(
    ['正常退货', '超过期限', '临时繁忙', '无权访问'],
    ['Eligible', 'Expired', 'Retry', 'No access'],
  )
  const options = [
    ['check', 'acceptance','企业验收中心','Enterprise checks',
      '打开本地报告，筛选失败项与上线前的待验项。','Open a local report and filter failures or missing target checks.'],
    ['order','pilots','行业试点与连接器','Industry pilots and connectors',
      '从九个行业示例中选一个，用自己的业务数据源替换合成记录。','Start with one of nine scenarios and connect your records.'],
    ['book','quality','知识验收实验室','Knowledge test lab',
      '导入测试集，切换身份和日期，找出越权或过期的结果。','Import fixtures, switch readers and dates, and catch unauthorized results.'],
    [
      'source',
      'connect',
      '多语言插件示例',
      'Plugin starters',
      '选择插件和语言，下载 Go、Python、Java 或 Node.js 项目。',
      'Pick a plugin and download a Go, Python, Java or Node.js starter.',
    ],
    [
      'workflow',
      'workflow',
      '可视化工作流',
      'Workflow builder',
      '连接节点并试跑，导出 Go、Python、Java 或 Node.js 项目。',
      'Build and test a graph. Export Go, Python, Java or Node.js projects.',
    ],
    [
      'order',
      'templates',
      '企业应用模板',
      'Enterprise templates',
      '改写知识助手、智能客服或审批助手的示例数据，下载可运行项目。',
      'Customize and download a knowledge, customer service or approval assistant.',
    ],
    [
      'plug',
      'plugins',
      '插件市场',
      'Plugin directory',
      '按来源、关键词和分类筛选保留的社区目录快照。',
      'Filter the archived community snapshot by source, keyword or category.',
    ],
    [
      'check',
      'compatibility',
      '插件兼容性认证',
      'Plugin compatibility',
      '选择多个插件，批量验证安装和调用，从报告筛出失败项。',
      'Batch check plugins, inspect calls and filter failures in local reports.',
    ],
    [
      'book',
      'knowledge',
      '知识库验收台',
      'Knowledge check',
      '切换客户和员工身份，检查召回、漏检和越权结果。',
      'Test retrieval and access across customer and staff identities. Chinese UI.',
    ],
  ]
  const suffix = version.slice(1)
  return `<main class="wrap compact preview" id="main">
  <div class="intro"><a class="tag" href="${release}"><i></i>GitHub ${version} ${icon('open')}</a>
  <h1>${t('开发预览', 'Developer preview')}</h1>
  <p>${t('在浏览器里编排工作流、选用社区插件，或从一个可运行的业务模板开始。无需账号和模型密钥。', 'Build a workflow, explore plugins or start from a runnable application. No account or model key required.')}</p>
  <nav class="jump"><a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise pilot guide')} ${icon('arrow')}</a><a href="${home}preview/deploy/">${t('企业私有化部署','Private deployment')} ${icon('arrow')}</a><a href="#trial">${t('试跑售后流程', 'Try a workflow')} ${icon('down')}</a><a href="#downloads">${t('下载 SDK', 'Download SDK')} ${icon('download')}</a></nav></div>
  <section class="labs">${options.map(([image, key, zh, en, cz, ce]) => `<a href="${['plugins', 'knowledge'].includes(key) ? base : home}preview/${key}/">${icon(image)}<h2>${t(zh, en)} ${icon('arrow')}</h2><p>${t(cz, ce)}</p></a>`).join('')}</section>
  <div class="tryout" id="trial"><div><h2>${t('试跑售后工作流', 'Run a support workflow')}</h2>
  <p>${t('浏览器实际执行 SDK 的 dag() 和文本检索。使用合成订单和固定规则，不连接模型、生产接口或第三方插件。', 'The SDK’s dag() and text retrieval run in your browser against synthetic orders and fixed rules. No model, production API or plugin runs here.')}</p>
  <fieldset id="cases"><legend>${t('切换场景即可运行', 'Choose a scenario to run')}</legend>
  ${cases.map((label, i) => `<button data-case="${assets[i]}" aria-pressed="${i === 0}">${label}</button>`).join('')}</fieldset>
  <p id="explain"></p><a class="more" href="${home}articles/workflows/">${t('理解并行、重试与恢复', 'Learn about retries and recovery')} ${icon('arrow')}</a></div>
  ${demo(t, true)}</div>
  <section class="trace"><div class="section-title"><h3>${t('执行记录', 'Execution trace')}</h3><a href="${github}/blob/main/site/demo.ts">${t('示例源码', 'View example')} ${icon('open')}</a></div>
  <div class="table-scroll"><table><thead><tr>${t(
    ['节点', '状态', '尝试次数', '耗时'],
    ['Step', 'Status', 'Attempts', 'Elapsed'],
  )
    .map((label) => '<th>' + label + '</th>')
    .join('')}</tr></thead>
  <tbody id="trace"></tbody></table></div></section>
  <section class="evidence"><div class="section-title"><h2>${t('社区插件历史回执', 'Community plugin history')}</h2><a href="${base}assets/community-checks.json">JSON ${icon('open')}</a></div>
  <p>${c.communityDate} · ${receipts.calls.length} ${t('次历史调用，展开可查看固定来源、参数和原始返回值。', 'recorded calls. Expand each entry for the source, inputs and original output.')}
  <a href="${base}preview/plugins/offline.html">${t('离线目录', 'The offline directory')}</a>${t('保留当时的社区快照。本次另行验证了固定版本的插件，见', ' preserves a community snapshot. See the separate pinned plugin checks for')} <a href="${home}preview/compatibility/#release">SDK ${version} ${t('兼容性报告', 'compatibility')} ${icon('arrow')}</a></p>
  ${receipts.calls.map((call) => `<details><summary><code>${esc(call.tool)}</code> <span>${esc(call.selector.split('#')[0])}</span></summary><pre>${esc(call.selector)}<br>${esc(JSON.stringify(call.args))}<br>${esc(call.text)}</pre><a class="more" href="${home}preview/connect/#${encodeURIComponent(call.selector)}">${t('生成示例项目', 'Get starter project')} ${icon('arrow')}</a></details>`).join('')}
  <a class="more" href="${home}articles/plugins/">${t('复现一次真实插件调用', 'Reproduce a plugin call')} ${icon('arrow')}</a></section>
  <section class="downloads" id="downloads">${sdkInstall(c)}</section>
  <section class="downloads"><h2>GitHub Releases · ${version}</h2>
  <p>${t('以下下载文件和在线生成项目的 SDK 均固定在', 'The archives below and the SDK in browser-generated projects are pinned to')} ${version}${t('。Python 和 Java 可使用下方归档，PyPI 与 Maven Central 尚未上架。', '. Use the archives for Python and Java. Publication on PyPI and Maven Central is pending.')}</p>
  <p>${t('官方 DeepSeek 端点和生产级多租户隔离仍需实测。', 'Hosted DeepSeek evaluation and production tenant isolation still require verification.')} <a href="${home}docs/production/">${t('六项生产验收', 'Production checks')}</a></p>
  <nav>${[
    ['Node.js · TGZ', download + archiveName(suffix)],
    ['Python · WHL', download + 'dsh_app_sdk-' + suffix.replace('-dev.', '.dev') + '-py3-none-any.whl'],
    ['Java · ZIP', download + 'dsh-app-java-' + suffix + '.zip'],
    ['Go · ' + version, home + 'docs/go/'],
    ['SHA256SUMS', download + 'SHA256SUMS'],
  ]
    .map(
      ([label, url]) =>
        `<a class="btn" href="${url}">${label} ${icon(url.startsWith(download) ? 'download' : 'arrow')}</a>`,
    )
    .join('')}</nav>
  <a class="more" href="${home}docs/distribution/">${t('各语言安装方法', 'Installation instructions')} ${icon('arrow')}</a></section></main>`
}
