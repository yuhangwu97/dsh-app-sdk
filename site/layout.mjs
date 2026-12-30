import { apiPages, homeExamples, sdkLanguages } from './content.mjs'
import { pluginFinder } from './plugin-finder.mjs'
import { directoryTitle, homeTour, pageTourDialog, pageTourLinks, tourAnchor, tourLink } from './tours.mjs'

const icons = {
  search: 'M20 20l-5-5M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  next: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  open: 'M6 18 18 6M7 6h11v11',
  play: 'M6 4v16l14-8z',
  film: 'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4m10 0h4M3 15h4m10 0h4',
  moon: 'M20 14a9 9 0 1 1-10-11 9 9 0 0 0 10 11Z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41',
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
  shield: 'M12 3l7 3v5c0 4.9-3 8.9-7 10-4-1.1-7-5.1-7-10V6l7-3Zm-2.5 9.2 1.8 1.8 3.7-4',
  lock: 'M6 11h12v9H6ZM8 11V7a4 4 0 1 1 8 0v4m-4 4v2',
  layers: 'M12 3 3 7.5 12 12l9-4.5L12 3ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  activity: 'M3 12h4l2.5-7 5 14 2.5-7h4',
  boxes: 'M12 2 4 6v6l8 4 8-4V6l-8-4ZM4 12l8 4 8-4M12 16v6M4 12v6l8 4 8-4v-6',
  rocket: 'M14 4c3 0 6 1 6 1s1 3 1 6c0 4-3.5 7-7 8l-3-3c1-3.5 4-7 8-7ZM9 15l-4 4m2-7-3 1 2 2m7 5 1-3-2-2',
  refresh: 'M3 12a9 9 0 0 1 15.5-6.3L21 8m0-5v5h-5M21 12a9 9 0 0 1-15.5 6.3L3 16m0 5v-5h5',
}

export const icon = (name) =>
  `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`

const githubMark =
  '<svg class="ic gh" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.49-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.34.66.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.96 0-.87.32-1.6.83-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.7 7.7 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.52.56.83 1.28.83 2.15 0 3.08-1.87 3.75-3.65 3.95.29.26.54.76.54 1.52l-.01 2.17c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"/></svg>'

export function renderShell({
  t,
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
  npm,
  notFound = false,
}) {
  const isApi = apiPages.some(([key]) => path === 'docs/' + key + '/')
  const isPlugin = path === 'preview/connect/' || path === 'preview/compatibility/'
  const links = [
    ['docs/', t('文档', 'Docs'), path.startsWith('docs/') && !isApi],
    ['docs/reference/', 'API', isApi],
    ['preview/', t('在线演练', 'Playground'), path.startsWith('preview/') && !isPlugin],
    ['preview/connect/', t('插件', 'Plugins'), isPlugin],
    ['articles/', t('技术文章', 'Articles'), path.startsWith('articles/')],
  ]
  const label = t('站内搜索', 'Search site')
  const pageTitle = esc(title)
  const docsStyles = notFound || path.startsWith('docs/') || (path.startsWith('articles/') && path !== 'articles/')
  const brand = `<a class="brand" href="${home}"><img src="${base}assets/icon.svg" width="32" height="32" alt=""><span>DSH App SDK</span></a>`
  return `<!doctype html>
<html lang="${t('zh-CN', 'en')}" data-home="${home}" data-version="${version}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle} · DSH App SDK</title>
<meta name="description" content="${esc(desc)}">
<meta name="color-scheme" content="light dark">
<link rel="canonical" href="${origin + home + path}">
<link rel="alternate" hreflang="zh-CN" href="${origin + base + path}">
<link rel="alternate" hreflang="en" href="${origin + base + 'en/' + path}">
<meta property="og:title" content="${pageTitle} · DSH App SDK">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${origin + home + path}">
<link rel="icon" href="${base}assets/icon.svg">
<script>try{const s=localStorage.getItem('dsh-app-theme');document.documentElement.dataset.theme=s||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch{}</script>
<link rel="stylesheet" href="${base}assets/site.css">
<link rel="stylesheet" href="${base}assets/tours.css?v=4">
${path === '' && !notFound ? '<link rel="stylesheet" href="' + base + 'assets/home.css?v=2">' : ''}
${path === 'preview/' ? '<link rel="stylesheet" href="' + base + 'assets/preview.css">' : ''}
${docsStyles ? '<link rel="stylesheet" href="' + base + 'assets/docs.css">' : ''}
<script type="module" src="${base}assets/site.js?v=4"></script></head>
<body>
<a class="skip" href="#main">${t('跳到正文', 'Skip to content')}</a>
<header><div class="top wrap${path === '' ? ' compact' : ''}">
${brand}
<nav id="topnav" aria-label="${t('主导航', 'Primary')}">${links.map(([url, text, current]) => `<a href="${home + url}"${current ? ` aria-current="${url === path ? 'page' : 'true'}"` : ''}>${text}</a>`).join('')}</nav>
<div class="actions"><button id="search" type="button" aria-label="${label}" aria-haspopup="dialog" aria-controls="find" aria-keyshortcuts="Control+K Meta+K">${icon('search')}<span>${t('搜索', 'Search')}</span><kbd aria-hidden="true">⌘ K</kbd></button>
<a class="locale" href="${other + path}" lang="${t('en', 'zh-CN')}" hreflang="${t('en', 'zh-CN')}" aria-label="${t('Switch to English', '切换到中文')}">${t('EN', '中')}</a>
<button id="theme" type="button" aria-label="${t('切换明暗主题', 'Toggle color theme')}"><span class="theme-sun">${icon('sun')}</span><span class="theme-moon">${icon('moon')}</span></button>
<a class="gh-link" href="${github}" aria-label="GitHub">${githubMark}</a>
<button class="mobile" id="menu" type="button" aria-label="${t('主菜单', 'Main menu')}" aria-controls="topnav" aria-expanded="false">${icon('menu')}${icon('close')}</button></div>
</div></header>
${body}
<footer class="site-footer"><div class="wrap compact footer-grid">
  <div class="footer-brand">
    ${brand}
    <p>${t('基于 DeepSeek Harness 的开源 SDK', 'Open-source SDK for DeepSeek Harness')}</p>
    <div class="footer-meta"><span>${t('独立社区项目', 'Independent community project')}</span><a href="${github}/blob/main/LICENSE">MIT License</a></div>
  </div>
  <div class="footer-col">
    <h2>${t('文档', 'Docs')}</h2>
    <a href="${home}docs/">${t('文档首页', 'Documentation home')}</a>
    <a href="${home}docs/quickstart/">${t('快速开始', 'Quickstart')}</a>
    <a href="${home}docs/enterprise/">${t('企业部署', 'Deployment')}</a>
    <a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise guide')}</a>
    <a href="${home}docs/isolation-check/">${t('凭据与进程隔离', 'Security and isolation')}</a>
    <a href="${home}docs/production/">${t('生产验收', 'Production checks')}</a>
    <a href="${home}docs/audit/">${t('审计与回执', 'Audit journal')}</a>
  </div>
  <div class="footer-col">
    <h2>${t('开发工具', 'Developer tools')}</h2>
    <a href="${home}docs/reference/">${t('SDK 方法参考', 'SDK reference')}</a>
    <a href="${home}docs/api/">${t('HTTP API 参考', 'HTTP API reference')}</a>
    <a href="${home}preview/">${t('在线演练', 'Playground')}</a>
    <a href="${home}preview/connect/">${t('插件示例生成器', 'Plugin starter generator')}</a>
    <a href="${home}preview/compatibility/">${t('插件兼容性', 'Plugin compatibility')}</a>
    <a href="${home}tours/"${path === 'tours/' ? ' aria-current="page"' : ''}>${t(...directoryTitle)}</a>
  </div>
  <div class="footer-col">
    <h2>${t('社区', 'Community')}</h2>
    <a href="${github}">GitHub ${icon('open')}</a>
    <a href="${github}/issues">${t('问题反馈与贡献', 'Issues and contributions')}</a>
    <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness ${icon('open')}</a>
    <a href="${home}docs/community/">${t('复用社区插件', 'Reuse community plugins')}</a>
    <a href="${home}articles/">${t('技术文章', 'Engineering notes')}</a>
  </div>
  <div class="footer-col">
    <h2>${t('版本', 'Versions')}</h2>
    <a href="${github}/releases/tag/v${npm.version}">${t('SDK 正式版', 'SDK release')} <span>v${npm.version}</span></a>
    <a href="${release}">${t('固定预览包', 'Pinned preview')} <span>${version}</span></a>
    <a href="${home}preview/#downloads">${t('安装与下载', 'Install and download')}</a>
  </div>
</div></footer>
<dialog id="find" aria-label="${label}">
  <div class="find-box">${icon('search')}<input id="query" type="search" aria-label="${label}" placeholder="${t('搜索文档、API 与工具', 'Search docs, APIs and tools')}" maxlength="100" autocomplete="off" autofocus><button type="button" aria-label="${t('关闭搜索', 'Close search')}">${icon('close')}</button></div>
  <p id="find-status" role="status"></p>
  <div id="matches"></div>
  <div class="find-footer">
    <div class="find-keys" aria-hidden="true"><span><kbd>↑</kbd> <kbd>↓</kbd> ${t('选择', 'Select')}</span><span><kbd>Enter</kbd> ${t('打开', 'Open')}</span><span><kbd>Esc</kbd> ${t('关闭', 'Close')}</span></div>
    <a class="find-tour" href="${home}tours/#${tourAnchor('search')}">${icon('play')} ${t('站内搜索演示', 'Site search demo')}</a>
  </div>
</dialog>
${notFound ? '' : pageTourDialog({ t, base, esc, icon }, path)}
</body></html>`
}

function demo(t, full = false) {
  const node = (key, img, label, value) =>
    `<div class="task" data-node="${key}"><span>${icon(img)} ${label}</span><strong>${value}</strong></div>`
  const wire = `<svg class="wire" viewBox="0 0 400 38" preserveAspectRatio="none" aria-hidden="true"><path d="M200 0V8Q200 19 190 19H110Q100 19 100 30V38M200 8Q200 19 210 19H290Q300 19 300 30V38"/><circle cx="200" cy="8" r="3"/></svg>`
  return `<section class="runner" aria-label="${t('工作流示例', 'Workflow example')}">
  <div class="window"><div class="window-dots" aria-hidden="true"><i></i><i></i><i></i></div><span>${icon('workflow')} ${t('售后助手', 'Support agent')}</span><span class="mono">LIVE DAG</span></div>
  <div class="graph">
  <div class="question">${icon('user')}<span id="prompt">${t('订单 A41 还能退货吗？', 'Can I still return order A41?')}</span></div>
  ${wire}<div class="branches">${node('policy', 'book', t('检索退货政策', 'Retrieve policy'), t('签收后 7 天内', '7-day return window'))}${node('delivery', 'order', t('查询订单', 'Look up order'), t('已签收 3 天', 'Delivered 3 days ago'))}</div>${wire}
  <div class="result" data-node="draft"><span class="tick">${icon('check')}</span><div><strong>${t('还可在 4 天内申请退货', '4 days left to request a return')}</strong><small>returns#p1 · v1</small></div></div>
  </div><div class="runbar"><span id="run-info" role="status">${t('本地示例 · 合成订单', 'Local example · synthetic data')}</span><button type="button" id="run">${icon('play')} ${full ? t('运行工作流', 'Run workflow') : t('运行示例', 'Run example')}</button></div></section>`
}

export function articleCard(c, item, image) {
  const { t, home, esc } = c
  const readTime = item.readTime ? `<span class="article-time">${t('约 ', '')}${esc(t(...item.readTime))}</span>` : ''
  return `<li><a class="article-card" href="${home}articles/${item.id}/">
    <span class="article-icon">${icon(image)}</span>
    <div><h3>${esc(t(...item.title))}</h3>
      <p>${esc(t(...item.blurb))}</p>
      <div class="article-meta"><span>${esc(t(...item.topic))}</span>${readTime}</div>
    </div>${icon('arrow')}
  </a></li>`
}

export function readingList(c) {
  const { t, articles } = c
  const groups = [
    ['workflows', 'workflow', t('插件与工作流', 'Plugins and workflows'), ['plugins', 'workflows', 'durable-receipts']],
    ['access', 'shield', t('知识检索与访问控制', 'Retrieval and access control'), ['rag', 'toctou-revocation', 'postgres-rls']],
    ['runtime', 'layers', t('运行时与 SDK 架构', 'Runtime and SDK architecture'), ['zero-trust-runtime', 'five-layer-architecture', 'multi-language-observability']],
    ['execution', 'lock', t('执行安全与边缘可观测', 'Execution safety & observability'), ['write-guardrail-kernel', 'middleware-and-tool-execution', 'edge-and-trace-observability']],
  ]
  const grouped = new Set(groups.flatMap(([, , , ids]) => ids))
  groups.push(['more', 'book', t('更多文章', 'More articles'), articles.filter(({ id }) => !grouped.has(id)).map(({ id }) => id)])
  return `<main class="wrap compact articles-index" id="main">
    <div class="intro"><h1>${t('技术文章', 'Engineering notes')}</h1><p>${t('结合源码和业务示例，了解 SDK 的设计与实现。', 'Explore the SDK through source code and integration examples.')}</p>
      ${pageTourLinks(c, 'articles/')}
    </div>
    ${groups.map(([key, image, title, ids]) => {
      const items = articles.filter(({ id }) => ids.includes(id))
      return items.length ? `<section class="article-group" aria-labelledby="articles-${key}">
        <h2 id="articles-${key}">${title}</h2>
        <ul class="article-grid" role="list">${items.map((item) => articleCard(c, item, image)).join('')}</ul>
      </section>` : ''
    }).join('')}
  </main>`
}

// The Go submodule has its own tag. Python is installed from source in the SDK tag.
const goVersion = '0.4.0'
const browserPackage = '@yuhangwu97/dsh-app-client'
function browserDistribution({ github, npm }) {
  const version = npm.clientVersion
  const registry = npm.clientPublished
  const source = registry ? 'npm' : 'GitHub Release'
  const url = registry ? `https://www.npmjs.com/package/${browserPackage}/v/${version}` : `${github}/releases/tag/v${version}`
  const target = registry ? `${browserPackage}@${version}` : `${github}/releases/download/v${version}/yuhangwu97-dsh-app-client-${version}.tgz`
  return { source, url, install: 'npm install --save-exact --ignore-scripts ' + target }
}
const archiveName = (version) => 'yuhangwu97-dsh-app-sdk-' + version + '.tgz'

function coreDistribution({ github, npm }) {
  if (npm.published) {
    const studio = npm.studioPublished
      ? `@yuhangwu97/dsh-app-studio@${npm.version}`
      : `${github}/releases/download/v${npm.version}/yuhangwu97-dsh-app-studio-${npm.version}.tgz`
    return {
      source: npm.studioPublished ? 'npm' : 'npm + GitHub Release',
      install: `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@${npm.version} ${studio}`,
    }
  }
  const downloads = 'https://yuhangwu97.github.io/dsh-app-sdk/downloads/'
  const target = downloads + archiveName(npm.version) + ' ' + downloads + 'yuhangwu97-dsh-app-studio-' + npm.version + '.tgz'
  return { source: 'rolling downloads', install: 'npm install --save-exact --ignore-scripts ' + target }
}

export function sdkInstall({ t, home, github, version, npm }) {
  const pkg = '@yuhangwu97/dsh-app-sdk'
  const pin = pkg + '@' + npm.version
  let instructions,
    commands,
    downloads = ''
  if (npm.published) {
    const studio = npm.studioPublished
      ? t('同时从 npm 安装同版本 Studio。', 'The same Studio version is installed from npm.')
      : t('Studio 的 npm 首次发布暂待完成，以下命令从 GitHub Release 安装同版本归档。', 'Studio is installed from the matching GitHub Release archive while its first npm publication is pending.')
    instructions = `<a href="https://www.npmjs.com/package/${pkg}/v/${npm.version}">${pin} ${icon('open')}</a> · ${t('核心 SDK 已发布到 npm。', 'The core SDK is published on npm.')} ${studio}`
    commands = coreDistribution({ github, npm }).install + '\nnpx --no-install dsh-app console --demo'
  } else if (version === 'v' + npm.version) {
    const download = github + '/releases/download/' + version + '/'
    const file = archiveName(npm.version)
    instructions = `GitHub Releases · ${version} · ${t('npm 待发布。下载到项目目录，核对 SHA-256 后安装。', 'npm publication pending. Download the archive into your project, verify its SHA-256 and run these commands.')}`
    downloads = `<nav><a class="btn primary" href="${download + file}">${icon('download')}${t('下载 Node.js 安装包', 'Download Node.js SDK')} · TGZ</a>
    <a class="btn" href="${download}SHA256SUMS">SHA256SUMS ${icon('download')}</a></nav>`
    commands = 'npm install --ignore-scripts ./' + file + '\nnpx --no-install dsh-app console --demo'
  } else {
    const rolling = 'https://yuhangwu97.github.io/dsh-app-sdk/downloads/'
    instructions = `<a href="${github}/tree/${npm.sourceCommit}">${t('源码', 'Source')} v${npm.version} · ${npm.sourceCommit.slice(0, 7)}</a> · ${t('npm 待发布。可下载官网滚动包，或用以下命令从固定提交构建。', 'npm publication pending. Download the rolling archives or build this pinned revision.')}`
    downloads = `<nav><a class="btn primary" href="${rolling}${archiveName(npm.version)}">${icon('download')}${t('下载官网滚动包', 'Download rolling SDK')} · TGZ</a>
    <a class="btn" href="${rolling}yuhangwu97-dsh-app-studio-${npm.version}.tgz">Studio · TGZ</a>
    <a class="btn" href="${rolling}yuhangwu97-dsh-app-plugin-kit-${npm.version}.tgz">Plugin kit · TGZ</a>
    <a class="btn" href="${home}docs/distribution/">${t('安装与校验', 'Install and verify')} ${icon('arrow')}</a></nav>`
    commands = `git clone ${github}.git dsh-console
cd dsh-console
git switch --detach ${npm.sourceCommit}
npm ci --ignore-scripts
npm run build
node dist/cli.js console --demo`
  }
  return `<h2>${t('安装 SDK，启动本地控制台', 'Install the SDK and run the console')}</h2>
  <p>${instructions}</p>${downloads}
  <div class="snippet"><div><span>Node.js 22+ host (24.22.3+/26.13.1+ DSH)</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>${commands}</code></pre></div>
  <p>${t('打开终端输出的本机地址，使用合成数据体验审批、预算和验收报告。', 'Open the printed loopback URL to explore approvals, budgets and reports with synthetic data.')} <a href="${home}docs/console/">${t('控制台接入指南', 'Console guide')}</a></p>`
}

function editor({ t, home, highlight }) {
  const examples = homeExamples(t)
  const tabs = examples.map(({ id }, i) =>
    `<button type="button" role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${id}.mjs</button>`,
  )
  const panels = examples.map(({ id, doc, code, hint, link }, i) =>
    `<section class="snippet" role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}"${i ? ' hidden' : ''}>
      <div class="sdk-editor-tools">
        <p>${hint} <a href="${home}docs/${doc}/">${link} ${icon('arrow')}</a></p>
        <button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button>
      </div>
      <pre tabindex="0"><span aria-hidden="true">${code.split('\n').map((_, n) => n + 1).join('\n')}</span><code>${highlight(code, 'js')}</code></pre>
    </section>`,
  )
  return `<div class="sdk-editor" data-tabs>
    <div role="tablist" aria-label="${t('Node.js 示例', 'Node.js examples')}">${tabs.join('')}</div>
    ${panels.join('')}
  </div>`
}

function languageBar({ home, t }) {
  const links = sdkLanguages.map(([slug, name, runtime]) => {
    const detail = t(runtime.replace('In-Process + Gateway', '进程内或网关').replace(' · Gateway', ' · 网关'), runtime)
    return `<a href="${home}docs/${slug}/"><strong>${name} ${icon('open')}</strong><span>${detail}</span></a>`
  })
  return `<nav class="sdk-languages" aria-label="${t('按语言查看文档', 'SDK guides by language')}">
    ${links.join('')}
  </nav>`
}

function architectureShowcase({ t, base, home }) {
  const guide = (path, zh, en) => `<a href="${home + path}">${t(zh, en)} ${icon('arrow')}</a>`
  const views = [
    {
      id: 'arch-overview',
      iconName: 'boxes',
      tab: t('系统总览', 'Overview'),
      file: t('overview-architecture.svg', 'overview-architecture-en.svg'),
      width: 1200,
      height: 660,
      alt: t(
        'DSH App SDK 系统架构总览：多语言 SDK、受信任宿主运行时与企业资产层',
        'DSH App SDK system architecture overview across client SDKs, trusted host runtime, and enterprise assets',
      ),
      meta: t(
        '多语言 SDK · 受信任宿主网关 · 隔离子进程桥接 · RAG / 模型 / MCP / 插件生态',
        'Multi-language SDKs · Trusted host gateway · Isolated child bridge · RAG / Models / MCP / Plugins',
      ),
    },
    {
      id: 'arch-security',
      iconName: 'shield',
      tab: t('安全边界', 'Security'),
      file: 'security-boundary.svg',
      width: 1200,
      height: 560,
      alt: t(
        'DSH App SDK 零信任宿主安全边界、隔离子进程运行时与三语言多租户网关架构图',
        'DSH App SDK zero-trust host security boundary, isolated child runtime, and 3-language gateway diagram',
      ),
      meta: t(
        '子进程 0 密钥 · 禁用内置 Shell/FS · 每步 TOCTOU 重验 · PostgreSQL FORCE RLS',
        '0 keys in child · Built-in shell/FS disabled · Mid-flight TOCTOU · PostgreSQL FORCE RLS',
      ),
    },
    {
      id: 'arch-layers',
      iconName: 'layers',
      tab: t('依赖分层', 'Dependencies'),
      file: 'layers-architecture.svg',
      width: 1200,
      height: 724,
      alt: t(
        'DSH App SDK 5 层严格单向依赖架构图（119 模块 · 580 内部导入 · 0 循环依赖）',
        'DSH App SDK strict 5-layer unidirectional architecture diagram (119 modules, 580 internal imports, 0 cycles)',
      ),
      meta: t(
        'npm run check:layers · 231 个模块 · 1062 条内部导入 · 0 循环依赖 · 按层子路径导出',
        'npm run check:layers · 231 modules · 1062 internal imports · 0 cycles · modular subpath exports',
      ),
    },
  ]
  const tabs = views.map(
    ({ id, iconName, tab }, i) =>
      `<button type="button" role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${icon(iconName)}<span>${tab}</span></button>`,
  )
  const panels = views.map(
    ({ id, file, width, height, alt, meta }, i) =>
      `<div role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}"${i ? ' hidden' : ''}>
        <div class="arch-frame">
          <a href="${base}assets/docs/${file}"><img loading="lazy" src="${base}assets/docs/${file}" width="${width}" height="${height}" alt="${alt}"></a>
        </div>
        <div class="arch-meta">
          <span>${meta}</span>
          <a href="${base}assets/docs/${file}">${t('查看高清原图', 'Full-size SVG')} ${icon('open')}</a>
        </div>
      </div>`,
  )
  return `<section class="sdk-arch" id="architecture" aria-labelledby="arch-title">
    <div class="wrap compact sdk-section sdk-split">
      <div>
        <h2 id="arch-title">${t('架构与安全边界', 'Architecture and security')}</h2>
        <p>${t('多语言 SDK 通过宿主网关运行隔离任务。模型密钥、数据库凭据和执行中的授权复核都留在宿主进程。', 'Client SDKs run isolated workloads through the host gateway. The host keeps model keys and database credentials and rechecks access during execution.')}</p>
        <nav class="sdk-links" aria-label="${t('架构与安全文档', 'Architecture and security guides')}">
          ${guide('docs/architecture/', '架构设计与决策记录', 'Architecture & decision records')}
          ${guide('docs/isolation-check/', '凭据与进程隔离测试', 'Credential & worker isolation')}
          ${guide('docs/tenant-gateway/', '多租户网关与授权复核', 'Tenant gateway & access rechecks')}
          ${guide('docs/postgres/', 'PostgreSQL FORCE RLS', 'PostgreSQL FORCE RLS')}
        </nav>
      </div>
      <div class="arch-stage" data-tabs>
        <div role="tablist" aria-label="${t('架构视图切换', 'Architecture diagrams')}">${tabs.join('')}</div>
        ${panels.join('')}
      </div>
    </div>
  </section>`
}

function browserInstall(c) {
  const { t, home, npm } = c
  const browser = browserDistribution(c)
  return `<section class="wrap compact sdk-section sdk-split" id="browser" aria-labelledby="browser-title">
    <div>
      <h2 id="browser-title">${t('给现有网关接入浏览器客户端', 'Connect a browser client to your gateway')}</h2>
      <p>${t('轻量客户端没有运行时依赖。从 v0.6.0 起，配合同版本网关可在 React 和 Vue 中恢复表单、审批进度和回执。', 'The lightweight client has no runtime dependencies. Since v0.6.0, a matching gateway lets React and Vue apps restore forms, approvals and receipts.')}</p>
      <nav class="sdk-links" aria-label="${t('浏览器客户端资源', 'Browser client resources')}">
        <a href="${home}docs/light-client/">${t('客户端接入指南', 'Browser client guide')} ${icon('arrow')}</a>
        <a href="${browser.url}">${browser.source} ${icon('open')}</a>
      </nav>
    </div>
    <div class="snippet sdk-command">
      <div><span>${browser.source} · v${npm.clientVersion}</span><button class="copy" type="button" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
      <pre tabindex="0"><code>${browser.install}</code></pre>
    </div>
  </section>`
}

function promoVideoShowcase({ t, base, home }) {
  return `<section class="wrap compact sdk-section sdk-promo" id="promo" aria-labelledby="promo-title">
    <div class="sdk-heading">
      <div>
        <h2 id="promo-title">${t('产品介绍视频：为什么企业 AI 应用需要写操作护栏', 'Product Overview: Why Enterprise AI Needs Write Guardrails')}</h2>
        <p>${t('3 分 36 秒完整拆解 DSH App SDK 0.14.0 的三层宿主桥接架构、先鉴权后审批的写护栏闭环、断线对账回执以及 6 个独立 npm 包的组合方式。', 'A 3m36s walkthrough of DSH App SDK 0.14.0: 3-layer host bridge isolation, human-approved write guardrails, lost-reply receipt reconciliation, and the 6-package modular design.')}</p>
      </div>
      <a class="more" href="${base}assets/tour/dsh-app-sdk-promo.mp4" target="_blank" rel="noopener">${t('打开 1080p 原视频', 'Open 1080p MP4')} ${icon('open')}</a>
    </div>
    <figure class="sdk-video-frame">
      <video controls playsinline preload="metadata" poster="${base}assets/tour/promo-poster.webp" width="1280" height="720" aria-label="${t('DSH App SDK 产品介绍视频（3 分 36 秒）', 'DSH App SDK product overview video (3 min 36 sec)')}">
        <source src="${base}assets/tour/dsh-app-sdk-promo.mp4" type="video/mp4">
      </video>
      <figcaption>
        <span>${t('1080p HD · 03:36 · MIT 开源 · 基于 DeepSeek Harness 与独立写护栏内核', '1080p HD · 03:36 · MIT Open Source · Built on DeepSeek Harness & Standalone Guardrail Kernel')}</span>
        <nav class="sdk-video-links" aria-label="${t('视频相关入口', 'Video related links')}">
          <a href="${home}docs/quickstart/">${t('3 分钟快速开始', 'Quickstart')} ${icon('arrow')}</a>
          <a href="${home}preview/">${t('在线演练场', 'Interactive Playground')} ${icon('arrow')}</a>
        </nav>
      </figcaption>
    </figure>
  </section>`
}

function workspaceShowcase({ t, base, home }) {
  return `<section class="wrap compact sdk-section sdk-showcase" id="workspace" aria-labelledby="workspace-title">
    <div class="sdk-heading">
      <div>
        <h2 id="workspace-title">${t('统一 DSH Workspace：对话驱动审批表单 + 护栏收件箱', 'Unified DSH Workspace: Chat-Driven Approval Forms & Guardrail Inbox')}</h2>
        <p>${t('基于 DeepSeek Harness AppFrame 把员工工作台与 Studio 治理台合二为一。对话发起采购、退款或调拨时原地弹出可编辑审批表单；审核通过后按幂等键写入一次并同步至审批收件箱与审计轨迹。', 'Studio governance and the employee workbench unified in one DeepSeek Harness AppFrame UI. Natural-language purchase, refund, or stock transfer requests render an editable approval form inline and sync live with the Write-Guardrail Approval Inbox.')}</p>
      </div>
      <a class="more" href="#install">${t('零令牌本地一键启动', 'Start locally with zero token setup')} ${icon('arrow')}</a>
    </div>
    <div class="sdk-showcase-grid">
      <figure class="sdk-shot-card">
        <a href="${base}assets/chat-approval-form.png">
          <img loading="lazy" src="${base}assets/chat-approval-form.png" width="1440" height="900" alt="${t('DSH Workspace 对话驱动采购审批表单截图', 'DSH Workspace chat-driven inline purchase approval form screenshot')}">
        </a>
        <figcaption>
          <strong>${t('1. 对话原地生成可编辑审批表单', '1. Inline Editable Approval Form in Chat')}</strong>
          <span>${t('模型调用写护栏工具后不直接落库，而是挂起检查点并在对话内弹出表单：支持审核前修订数量/预算、填写审批意见，一键通过或驳回。', 'Write tools suspend instead of mutating downstream systems, rendering an editable inline form with field-edit audit tracking, approve/reject controls, and verified receipts.')}</span>
        </figcaption>
      </figure>
      <figure class="sdk-shot-card">
        <a href="${base}assets/studio-approvals.png">
          <img loading="lazy" src="${base}assets/studio-approvals.png" width="1440" height="900" alt="${t('DSH Workspace 审批收件箱与写操作护栏检查器截图', 'DSH Workspace Approval Inbox and Write-Guardrail Inspector screenshot')}">
        </a>
        <figcaption>
          <strong>${t('2. 审批收件箱与写操作护栏检查器', '2. Approval Inbox & Write-Guardrail Inspector')}</strong>
          <span>${t('同一界面内集中查看 authorize 鉴权、SoD 双人复核、幂等键、CAS 版本号与三步审批回执链路，并可切换应用预算、能力策略与操作审计。', 'Inspect authorization checks, separation of duties (SoD), idempotency keys, CAS revisions, and 3-step receipt pipelines alongside app budgets, policies, and audit trails.')}</span>
        </figcaption>
      </figure>
    </div>
    <div class="sdk-showcase-pills" aria-label="${t('核心亮点', 'Key highlights')}">
      <span>${icon('check')}${t('本地免密直进 · 生产显式令牌 fail-closed', 'Zero-token local demo · fail-closed production tokens')}</span>
      <span>${icon('shield')}${t('先鉴权 → 人工审批 → 幂等写入 → 断线对账', 'Authorize → Human approval → Idempotent write → Reconcile')}</span>
      <span>${icon('layers')}${t('一套 React 18 前端统一 Studio 与工作台', 'Single React 18 UI unifying Studio & Workbench')}</span>
    </div>
    <nav class="sdk-links" aria-label="${t('工作空间相关指南', 'Workspace guides')}">
      <a href="${home}docs/tool-approval/">${t('工具审批与回执恢复', 'Tool approval & reconciliation')} ${icon('arrow')}</a>
      <a href="${home}docs/erp-integration-30min/">${t('30 分钟接入你的 ERP', 'Connect your ERP in 30 minutes')} ${icon('arrow')}</a>
      <a href="${home}docs/studio-package/">${t('Studio 统一包指南', 'Unified Studio package guide')} ${icon('arrow')}</a>
    </nav>
  </section>`
}

function packageMatrix({ t, home, npm }) {
  const cards = [
    {
      name: '@yuhangwu97/dsh-app-sdk',
      badge: t('核心 SDK · ≤30 MiB', 'Core SDK · ≤30 MiB'),
      desc: t('createAgent、createApp、写审批、工作流/Saga、知识库、连接器与网关。', 'createAgent, createApp, write approvals, workflows/sagas, knowledge, connectors & gateway.'),
      cmd: `npm install --save-exact @yuhangwu97/dsh-app-sdk@${npm.version}`,
      doc: 'docs/quickstart/',
      docLabel: t('快速开始', 'Quickstart'),
    },
    {
      name: '@yuhangwu97/dsh-app-guardrails',
      badge: t('独立写护栏包 · 零 DSH', 'Standalone Guardrails'),
      desc: t('框架无关护栏内核、MCP 审批代理、HTTP Sidecar 与 Write-Safe 自检。', 'Framework-agnostic write kernel, MCP approval proxy, HTTP sidecar & Write-Safe conformance.'),
      cmd: `npm install --save-exact @yuhangwu97/dsh-app-guardrails@${npm.version}`,
      doc: 'docs/guardrails-package/',
      docLabel: t('护栏包指南', 'Guardrails guide'),
    },
    {
      name: '@yuhangwu97/dsh-app-studio',
      badge: t('统一 DSH Workspace', 'Unified Workspace'),
      desc: t('AppFrame 合一控制台：对话审批表单、收件箱、策略编辑、审计与生产验收。', 'AppFrame console + workbench: chat approval forms, inbox, policy editor, audit & verifiers.'),
      cmd: `npm install --save-exact @yuhangwu97/dsh-app-studio@${npm.version}`,
      doc: 'docs/studio-package/',
      docLabel: t('Studio 指南', 'Studio guide'),
    },
    {
      name: '@yuhangwu97/dsh-app-runtime-dsh',
      badge: t('可选 DSH 运行时', 'Opt-in DSH Runtime'),
      desc: t('固定 8 个 @deepseek-ai/*@0.3.0-rc.4 依赖，供原生 DSH 插件与能力 worker 使用。', 'Pins 8 @deepseek-ai/*@0.3.0-rc.4 packages for native DSH plugins and capability workers.'),
      cmd: `npm install --save-exact @yuhangwu97/dsh-app-runtime-dsh@${npm.version}`,
      doc: 'docs/size-budget/',
      docLabel: t('体积与环境', 'Size & Node'),
    },
    {
      name: '@yuhangwu97/dsh-app-plugin-kit',
      badge: t('插件校验与 CI', 'Plugin Testing & CI'),
      desc: t('dsh-plugin CLI（test / report / badge / matrix）与兼容矩阵生成。', 'dsh-plugin CLI (test, report, badge, matrix) and compatibility matrix builder.'),
      cmd: `npm install --save-dev --save-exact @yuhangwu97/dsh-app-plugin-kit@${npm.version}`,
      doc: 'docs/plugin-kit/',
      docLabel: t('plugin-kit 指南', 'Plugin-kit guide'),
    },
    {
      name: '@yuhangwu97/dsh-app-client',
      badge: t('零依赖浏览器客户端', 'Browser Fetch/SSE'),
      desc: t('零运行时依赖 Fetch/SSE 客户端，附带 React、Vue 与 Vercel AI SDK 适配器。', 'Zero-dependency Fetch/SSE browser client with React, Vue, and Vercel AI SDK adapters.'),
      cmd: `npm install --save-exact @yuhangwu97/dsh-app-client@${npm.version}`,
      doc: 'docs/light-client/',
      docLabel: t('客户端指南', 'Client guide'),
    },
  ]
  return `<section class="sdk-band" id="packages" aria-labelledby="packages-title">
    <div class="wrap compact sdk-section">
      <div class="sdk-heading">
        <div>
          <h2 id="packages-title">${t(`0.14.0 全家桶：6 个独立 npm 包`, `0.14.0 Suite: Six Published npm Packages`)}</h2>
          <p>${t('按需组合：宿主模式默认只装核心包（Node.js 22+）；只加护栏可单装 guardrails；需要工作台或 DSH 插件再加装 Studio 与 runtime-dsh。', 'Mix and match what you need: host mode needs only core (Node.js 22+); adopt guardrails standalone, or add Studio and runtime-dsh.')}</p>
        </div>
        <a class="more" href="${home}docs/distribution/">${t('完整安装与校验说明', 'Full distribution guide')} ${icon('arrow')}</a>
      </div>
      <div class="sdk-packages-grid">
        ${cards
          .map(
            (card) => `<article class="sdk-pkg-card">
              <div class="sdk-pkg-head">
                <strong>${card.name}</strong>
                <span>${card.badge}</span>
              </div>
              <p>${card.desc}</p>
              <div class="snippet sdk-pkg-cmd">
                <div><span>npm v${npm.version}</span><button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
                <pre tabindex="0"><code>${card.cmd}</code></pre>
              </div>
              <a class="more" href="${home + card.doc}">${card.docLabel} ${icon('arrow')}</a>
            </article>`,
          )
          .join('')}
      </div>
    </div>
  </section>`
}

function enterpriseInstall({ t, base, home, sourceVersion, github, npm }) {
  const core = coreDistribution({ github, npm })
  const file = archiveName(sourceVersion.slice(1))
  const downloads = base + 'downloads/'
  const commands = `npm init -y
${core.install}
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
npm start                     # ${t('本地回环免密直进，打开即用', 'Zero-token local loopback demo')}
# ${t('接入真实 DeepSeek 对话驱动审批表单：', 'Enable live DeepSeek + chat-driven approval forms:')}
# DSH_LIVE_MODEL=1 DEEPSEEK_API_KEY=sk-... npm start`
  return `<section class="sdk-band" id="install" aria-labelledby="install-title">
    <div class="wrap compact sdk-section">
      <div class="sdk-heading">
        <div>
          <h2 id="install-title">${t('部署统一 DSH Workspace', 'Deploy the Unified DSH Workspace')}</h2>
          <p>${t('在一个基于 DeepSeek Harness AppFrame 的工作空间里完成对话审批表单、护栏收件箱、知识检索与 Studio 治理。', 'Run chat-driven approval forms, the guardrail inbox, handbook retrieval, and Studio governance in one DeepSeek Harness AppFrame workspace.')}</p>
        </div>
        <a class="more" href="${home}docs/studio-deploy/">${t('Docker 部署指南', 'Docker deployment guide')} ${icon('arrow')}</a>
      </div>
      <div class="sdk-columns sdk-workbench">
        <div>
          <h3>${t('工作空间 ZIP', 'Workspace ZIP')}</h3>
          <p>${t('解压并安装依赖后，运行', 'Unzip, install dependencies and run')} <code>npm run studio</code> ${t('打开', 'to open')} <a href="${home}docs/studio/">${t('统一 DSH Workspace（审批、应用、策略与审计）', 'the unified DSH Workspace (approvals, apps, policies, and audit)')}</a>${t('。', '.')}</p>
          <div class="buttons">
            <a class="btn" href="${downloads}dsh-workspace.zip">${icon('download')}${t('下载工作空间', 'Download workspace')}</a>
            <a class="btn" href="${downloads}dsh-workspace.zip.sha256">SHA-256</a>
          </div>
          <a class="sdk-workbench-image" href="${base}assets/enterprise-workbench.png"><img loading="lazy" src="${base}assets/enterprise-workbench.png" width="1440" height="900" alt="${t('统一 DSH Workspace 企业知识检索运行截图', 'Unified DSH Workspace enterprise knowledge retrieval screenshot')}"></a>
        </div>
        <div>
          <h3>${t('用 CLI 生成项目（本地免密直进）', 'Generate a project with the CLI (zero-token local demo)')}</h3>
          <p>${t('在空目录生成统一的 DeepSeek Harness React 18 前端与 Node.js 22+ 网关。', 'Start in an empty directory to generate the unified DeepSeek Harness React 18 UI and Node.js 22+ gateway.')}</p>
          <div class="snippet sdk-command">
            <div><span>Node.js 22+ host (24.22.3+/26.13.1+ DSH) · Bash<br>v${npm.version} · ${core.source}</span><button class="copy" type="button" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
            <pre tabindex="0"><code>${commands}</code></pre>
          </div>
          <p>${t('本地体验无需配置令牌，打开终端输出的地址即可直接使用；生产环境显式设置 <code>DSH_SESSION_TOKEN</code> 即可切回严格鉴权模式。', 'Local loopback demos auto-unlock with no manual token entry; set <code>DSH_SESSION_TOKEN</code> explicitly in production for strict fail-closed session verification.')}</p>
          <nav class="sdk-links" aria-label="${t('工作台开发指南', 'Workbench developer resources')}">
            <a href="${home}docs/quickstart/">${t('SDK 接入指南', 'SDK quickstart')} ${icon('arrow')}</a>
            <a href="${github}/tree/main/studio/enterprise-web">${t('前端源码', 'UI source')} ${icon('open')}</a>
          </nav>
        </div>
      </div>
      <div class="sdk-distribution">
        <div>
          <h3>${t('SDK 滚动构建', 'Rolling SDK build')}</h3>
          <p>${sourceVersion} · main · ${t('下载后核对源提交和 SHA-256。', 'Verify the source commit and SHA-256 after downloading.')}</p>
        </div>
        <nav class="sdk-links" aria-label="${t('滚动构建下载与校验', 'Rolling build download and verification')}">
          <a href="${downloads + file}">${icon('download')}${t('下载 TGZ', 'Download TGZ')}</a>
          <a href="${downloads + 'yuhangwu97-dsh-app-studio-' + sourceVersion.slice(1) + '.tgz'}">Studio TGZ</a>
          <a href="${downloads + 'yuhangwu97-dsh-app-plugin-kit-' + sourceVersion.slice(1) + '.tgz'}">${t('插件包 TGZ', 'Plugin kit TGZ')}</a>
          <a href="${downloads}SHA256SUMS">SHA-256 ${icon('arrow')}</a>
          <a href="${downloads}SOURCE_COMMIT">${t('源提交', 'Source commit')} ${icon('arrow')}</a>
          <a href="#console">${t('固定版控制台', 'Pinned console')} ${icon('arrow')}</a>
        </nav>
      </div>
    </div>
  </section>`
}

export function landing(c) {
  const { t, home, base, github, npm, version, release } = c
  const guide = (path, zh, en) => `<a href="${home + path}">${t(zh, en)} ${icon('arrow')}</a>`
  const sdkVersion = 'v' + npm.version
  const hasRelease = npm.published || version === sdkVersion
  const releaseUrl = hasRelease ? github + '/releases/tag/' + sdkVersion : github + '/tree/' + npm.sourceCommit
  const releaseStatus = npm.published
    ? t('已发布至 npm', 'Published to npm')
    : (hasRelease ? 'GitHub Release' : t('源码构建', 'Source build'))
  const { items: [overview, ...examples] } = homeTour(c)
  return `<main id="main" class="sdk-home">
  <section class="sdk-intro" aria-labelledby="home-title">
    <div class="wrap compact sdk-split">
      <div class="sdk-copy">
        <a class="sdk-release" href="${releaseUrl}">Node.js SDK ${sdkVersion} · ${releaseStatus} ${icon('open')}</a>
        <h1 id="home-title">${t('<span style="white-space: nowrap">把 <span style="color: var(--accent)">AI Agent</span></span><br> <span style="white-space: nowrap">接入现有业务</span>', 'Connect AI agents to your systems')}</h1>
        <p>${t('基于 DeepSeek Harness 的企业级 AI Agent 应用与写操作护栏 SDK：让 Agent 查数据简单，让下单、退款、调库存先鉴权、对话弹出可编辑审批表单、幂等写入、断线对账、全程审计。', 'Enterprise AI Agent & write-guardrail SDK on DeepSeek Harness: keep reads fast and make purchase orders, refunds, and inventory writes authorized, human-approved via inline forms, idempotent, reconcilable, and audited.')}</p>
        <div class="buttons">
          <a class="btn primary" href="#workspace">${t('体验统一工作台', 'Explore DSH Workspace')} ${icon('arrow')}</a>
          <a class="btn" href="#console">${t('快速安装', 'Quickstart')}</a>
          <a class="btn" href="#trial">${icon('play')} ${t('在线试跑', 'Try in browser')}</a>
        </div>
        <div class="sdk-films">
          <a class="sdk-tour-link" href="#promo">${icon('play')} <span>${t('产品介绍视频', 'Product video')}</span> <time datetime="PT3M36S">03:36</time></a>
          ${tourLink(c, overview, 'tour', { className: 'sdk-tour-link', label: t('快速概览', 'Quick tour'), duration: 36 })}
          <a class="sdk-tour-link" href="${home}tours/">${t('全部功能演示', 'All feature demos')} ${icon('arrow')}</a>
        </div>
      </div>
      ${editor(c)}
    </div>
  </section>
  <nav class="sdk-nav" aria-label="${t('首页章节', 'On this page')}">
    <div class="wrap compact">
      <a href="#promo">${icon('play')}${t('介绍视频', 'Video')}</a>
      <a href="#workspace">${icon('shield')}${t('审批工作台', 'Workspace')}</a>
      <a href="#packages">${icon('boxes')}${t('6 个包', 'Packages')}</a>
      <a href="#console">${icon('terminal')}${t('安装', 'Install')}</a>
      <a href="#trial">${icon('play')}${t('在线试跑', 'Playground')}</a>
      <a href="#business">${icon('source')}${t('业务接入', 'Integration')}</a>
      <a href="#plugins">${icon('plug')}${t('插件', 'Plugins')}</a>
      <a href="#architecture">${icon('layers')}${t('架构', 'Architecture')}</a>
    </div>
  </nav>
  ${promoVideoShowcase(c)}
  ${workspaceShowcase(c)}
  ${packageMatrix(c)}
  <section class="wrap compact sdk-section" id="console" aria-label="${t('服务端 SDK 安装', 'Server SDK installation')}">
    <div class="downloads sdk-install">${sdkInstall(c)}</div>
    <nav class="sdk-links" aria-label="${t('安装后续步骤', 'Next steps after installation')}">
      ${guide('docs/quickstart/', '开发第一个 Agent', 'Build your first agent')}
      ${guide('preview/#downloads', '多语言安装与发行归档', 'SDK downloads and archives')}
    </nav>
  </section>
  <section class="sdk-band" id="trial" aria-labelledby="workflow-title">
    <div class="wrap compact sdk-section sdk-split">
      <div>
        <h2 id="workflow-title">${t('试跑一笔退货订单', 'Run a return workflow')}</h2>
        <p>${t('并行查询退货政策和签收日期，算出剩余天数。示例在浏览器中运行，使用合成数据，无需 API 密钥。', 'Check a return policy and a delivery date in parallel to calculate the days remaining. This browser demo uses synthetic orders and requires no API key.')}</p>
        <a class="more" href="${home}preview/#trial">${t('切换订单并查看执行记录', 'Try more scenarios and inspect the trace')} ${icon('arrow')}</a>
        <nav class="sdk-links" aria-label="${t('工作流演示动图', 'Workflow GIFs')}">
          ${examples.map((item) => tourLink(c, item, tourAnchor(item.key), { label: t(`${item.title}动图`, `${item.title} GIF`) })).join('')}
        </nav>
      </div>
      ${demo(t)}
    </div>
  </section>
  <section class="wrap compact sdk-section" id="business" aria-labelledby="business-title">
    <div class="sdk-heading">
      <h2 id="business-title">${t('接入业务系统与知识库', 'Connect business systems and knowledge')}</h2>
      <a class="more" href="${home}docs/business/">${t('业务系统接入指南', 'Business integration guide')} ${icon('arrow')}</a>
    </div>
    <div class="sdk-columns">
      <div>
        <h3>${t('业务工具与审批', 'Business tools and approvals')}</h3>
        <nav class="sdk-links" aria-label="${t('业务应用开发文档', 'Business app guides')}">
          ${guide('docs/connectors/', '接入业务数据', 'Connect business data')}
          ${guide('docs/app-presets/', '应用预设', 'App presets')}
          ${guide('docs/openapi-tools/', '用 OpenAPI 生成界面', 'Generate UI from OpenAPI')}
          ${guide('docs/chat-ui/', 'React / Vue 表单与会话恢复', 'React / Vue forms and chat recovery')}
          ${guide('docs/task-client/#followapproval', '跟踪审批结果', 'Follow approvals')}
          ${guide('docs/app-worker/', '恢复后台任务', 'Recover background tasks')}
          ${guide('docs/dev-tools/', '本地调试器', 'Local debugger')}
        </nav>
      </div>
      <div>
        <h3>${t('知识检索与评测', 'Knowledge retrieval and evaluation')}</h3>
        <nav class="sdk-links" aria-label="${t('知识库文档', 'Knowledge base guides')}">
          ${guide('docs/library/', '知识库与读者权限', 'Library and reader access')}
          ${guide('docs/library-import/', '导入 PDF、Word 和 Excel', 'Import PDF, Word and Excel')}
          ${guide('docs/vectors/', '向量检索、混合检索与重排序', 'Vector search, hybrid search and reranking')}
          ${guide('docs/rag/', '接入 Dify 或 RAGFlow', 'Connect Dify or RAGFlow')}
          ${guide('preview/quality/', '评测检索质量', 'Evaluate retrieval quality')}
        </nav>
      </div>
    </div>
    ${languageBar(c)}
  </section>
  ${npm.clientVersion ? browserInstall(c) : ''}
  <section class="sdk-band" aria-labelledby="examples-title">
    <div class="wrap compact sdk-section">
      <div class="sdk-heading">
        <h2 id="examples-title">${t('业务示例与模板', 'Business examples and templates')}</h2>
      </div>
      <div class="sdk-columns">
        <div>
          <h3>${t('办公助手示例', 'Office agent example')}</h3>
          <p>${t('用 createApp 接入人事、财务、库存、采购、销售和工单。出差示例检查假期、预算和库存，等仓管批准后再预留物资。无需模型密钥。', 'Use createApp to connect HR, finance, inventory, procurement, sales and support. The travel demo checks leave, budget and stock, then waits for the stock manager to approve a reservation. No model key required.')}</p>
          <a class="more" href="${base}downloads/dsh-office.zip">${icon('download')} ${t('下载办公示例 ZIP', 'Download office demo ZIP')}</a>
          <nav class="sdk-links" aria-label="${t('更多业务示例', 'More business examples')}">
            ${guide('docs/refund/', '订单退款', 'Order refunds')}
            ${guide('docs/replenishment/', '库存补货指南', 'Stock replenishment guide')}
            ${guide('docs/composed-app/', '组合应用示例', 'Compose an app')}
          </nav>
        </div>
        <div>
          <h3>${t('应用模板', 'App templates')}</h3>
          <p>${t('模板中心使用历史预览归档', 'Template projects use the historical preview archive')} <a href="${release}"><code>${version}</code></a>${t('。部署前请核对项目依赖。', '. Check project dependencies before deployment.')}</p>
          <nav class="sdk-links" aria-label="${t('模板与试点', 'Templates and pilots')}">
            ${guide('preview/templates/', '下载应用模板', 'Download app templates')}
            ${guide('preview/pilots/', '行业试点', 'Industry pilots')}
          </nav>
        </div>
      </div>
    </div>
  </section>
  <section class="wrap compact sdk-section" id="plugins" aria-labelledby="plugins-title">
    <div class="sdk-heading">
      <div>
        <h2 id="plugins-title">${t('用 DSH 插件扩展应用', 'Extend your app with DSH plugins')}</h2>
        <p>${t('选一个兼容的 npm 包或 GitHub 仓库，生成包含工具调用示例的项目。', 'Pick a compatible npm package or GitHub repository to generate a starter with tool calls.')}</p>
      </div>
      <a class="more" href="${base}preview/plugins/">${t('浏览插件目录', 'Browse the plugin directory')} ${icon('open')}</a>
    </div>
    ${pluginFinder(c)}
    <nav class="sdk-links" aria-label="${t('插件开发', 'Plugin development')}">
      ${guide('docs/community/', '接入 npm 和 GitHub 包', 'Use npm and GitHub packages')}
      ${guide('preview/compatibility/', '检查插件兼容性', 'Check compatibility')}
      ${guide('docs/extensions/', '安装、升级与锁定版本', 'Install, upgrade and pin')}
      ${guide('docs/connector-market/', '企业连接器市场', 'Enterprise connector market')}
      ${guide('docs/plugin-development/', '开发插件', 'Build a plugin')}
    </nav>
  </section>
  ${architectureShowcase(c)}
  <section class="wrap compact sdk-section" id="automation" aria-labelledby="automation-title">
    <div class="sdk-heading">
      <h2 id="automation-title">${t('编排、发布与运维', 'Workflow design, rollout and operations')}</h2>
      <a class="more" href="${home}docs/">${t('浏览开发文档', 'Browse the docs')} ${icon('arrow')}</a>
    </div>
    <div class="sdk-columns">
      <div>
        <h3>${t('编排并发布应用', 'Design and publish apps')}</h3>
        <nav class="sdk-links" aria-label="${t('编排与发布指南', 'Workflow design and publishing guides')}">
          ${guide('docs/studio/', '在画布编排分支与并行路径', 'Build branches and parallel paths')}
          ${guide('docs/flow-controls/', '输入映射、条件与异常', 'Inputs, conditions and errors')}
          ${guide('preview/workflow/', '试用工作流导出', 'Try the workflow exporter')}
          ${guide('docs/exchange/', '在私有市场分发模板', 'Share templates in a private market')}
          ${guide('docs/publishing/', '灰度发布与回滚', 'Roll out and roll back')}
          ${guide('docs/runs/', '回放多 Agent 运行', 'Replay multi-agent runs')}
        </nav>
      </div>
      <div>
        <h3>${t('调度与运行监控', 'Schedule and monitor runs')}</h3>
        <nav class="sdk-links" aria-label="${t('任务触发与运维指南', 'Triggers and operations guides')}">
          ${guide('docs/schedules/', '定时任务', 'Scheduled runs')}
          ${guide('docs/webhooks/', 'Webhook 与运行通知', 'Webhooks and run events')}
          ${guide('docs/queue/', '任务队列与死信', 'Job queues and dead letters')}
          ${guide('docs/recovery/', '从断点恢复运行', 'Resume from checkpoints')}
          ${guide('docs/operations/', '运行指标与故障排查', 'Run metrics and troubleshooting')}
        </nav>
      </div>
    </div>
    <div class="sdk-topics">
      <h3>${t('企业接入与治理', 'Enterprise setup and governance')}</h3>
      <nav class="sdk-links" aria-label="${t('企业接入文档', 'Enterprise integration guides')}">
        ${guide('docs/onboarding/', '企业开户与成员目录', 'Tenants and members')}
        ${guide('docs/sso/', '企业单点登录', 'Enterprise SSO')}
        ${guide('docs/api-keys/', '应用 API Key', 'Application API keys')}
        ${guide('docs/model-gateway/', '企业模型网关', 'Model gateway')}
        ${guide('docs/model-center/', '模型路由与成本', 'Model routing and costs')}
      </nav>
    </div>
  </section>
  ${enterpriseInstall(c)}
  <section class="wrap compact sdk-section sdk-production" aria-labelledby="production-title">
    <h2 id="production-title">${t('生产环境接入与验收', 'Production rollout and validation')}</h2>
    <nav class="sdk-links" aria-label="${t('部署与验收文档', 'Deployment and validation guides')}">
      ${guide('docs/enterprise-guide/', '企业接入指南', 'Enterprise integration guide')}
      ${guide('preview/deploy/', '私有化部署选型', 'Private deployment options')}
      ${guide('docs/production/', '生产检查', 'Production checks')}
      ${guide('preview/acceptance/', '查看验收报告', 'View validation reports')}
    </nav>
  </section>
  </main>`
}

export function preview(c) {
  const { t, base, home, version, release, receipts, esc, github, download, npm, highlight } = c
  const suffix = version.slice(1)
  const whlName = 'dsh_app_sdk-' + suffix.replace('-dev.', '.dev') + '-py3-none-any.whl'
  const browser = browserDistribution(c)
  const core = coreDistribution(c)
  const releasePublished = npm.published || version === 'v' + npm.version
  const liveTagUrl = releasePublished ? github + '/releases/tag/v' + npm.version : github + '/tree/' + npm.sourceCommit
  const pythonVersion = npm.pythonVersion ?? npm.version

  const presets = [
    {
      id: 'standard',
      kind: 'pass',
      title: t('可退货', 'Eligible return'),
      desc: t('A41 已签收 3 天，仍在退货期内。', 'A41 arrived 3 days ago, within the return window.'),
    },
    {
      id: 'expired',
      kind: 'rule',
      title: t('已过退货期', 'Return window closed'),
      desc: t('B12 已签收 9 天，超过 7 天期限。', 'B12 arrived 9 days ago, beyond the 7-day window.'),
    },
    {
      id: 'retry',
      kind: 'retry',
      title: t('重试政策查询', 'Retry policy lookup'),
      desc: t('遇到 TENANT_BUSY 时，只重试政策查询。', 'On TENANT_BUSY, only the policy lookup retries.'),
    },
    {
      id: 'denied',
      kind: 'denied',
      title: t('拒绝跨用户访问', 'Access denied'),
      desc: t('其他用户查询 A41，草稿不会生成。', 'Another user requests A41. The draft is skipped.'),
    },
  ]

  const initialTs = `import { DshError, textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { dag } from '@yuhangwu97/dsh-app-sdk/orchestration'

const principal = { tenant: 'shop', user: 'lin' }
const flow = dag({ concurrency: 2 })
  .node('policy', [], async ({ principal, signal }) => {
    const [p] = await knowledge.search('returns', principal, 1)
    if (p?.revision !== '1') throw new DshError('INSUFFICIENT_EVIDENCE')
    return { source: p.id, days: 7 }
  }, { retry: { idempotentRead: true, on: ['TENANT_BUSY'], maxAttempts: 2 } })
  .node('delivery', [], ({ principal }) => lookupOrder(principal, 'A41'))
  .node('draft', ['policy', 'delivery'], ({ deps }) => ({
    remaining: Math.max(0, deps.policy.days - deps.delivery),
    source: deps.policy.source,
  }))

const { results, trace } = await flow.run(null, principal)`

  const initialGo = `package main

import (
  "context"
  dsh "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
  client := dsh.NewClient(dsh.Config{BaseURL: "http://127.0.0.1:4010", Token: token})
  res, err := client.RunWorkflow(context.Background(), dsh.WorkflowRequest{
    Workflow:  "support-returns",
    Principal: dsh.Principal{Tenant: "shop", User: "lin"},
    Input:     map[string]any{"order": "A41", "fault": "none"},
  })
  // Host enforces identity(), Authorize() and returns trace + citations
  _, _ = res, err
}`

  const initialPy = `from dsh_app_sdk import DshClient, Principal

client = DshClient(base_url="http://127.0.0.1:4010", token=token)
run = client.run_workflow(
    workflow="support-returns",
    principal=Principal(tenant="shop", user="lin"),
    payload={"order": "A41", "fault": "none"},
)
# Inspect structured DAG trace, citation revision and receipt
print(run.output, run.citations, run.trace)`

  const codeTabs = [
    ['ts', 'TypeScript', 'typescript', 'Node.js 22+ host (24.22.3+/26.13.1+ DSH) · In-Process + Gateway', initialTs],
    ['go', 'Go', 'go', 'Go 1.22+ · In-Process & Gateway', initialGo],
    ['py', 'Python', 'python', 'Python 3.10+ · In-Process & Gateway', initialPy],
  ]

  const labs = [
    ['build', t('构建应用', 'Build applications'), [
      ['workflow', 'workflow', t('工作流编排', 'Workflow builder'),
        t('试跑并行与重试，导出 TypeScript、Go 或 Python 项目。', 'Try parallel steps and retries, then export a TypeScript, Go or Python project.')],
      ['boxes', 'templates', t('企业应用模板', 'App templates'),
        t('配置并下载知识、客服或审批助手。', 'Configure and download a knowledge, support or approval assistant.')],
    ]],
    ['plugins', t('接入插件', 'Integrate plugins'), [
      ['source', 'connect', t('插件示例生成器', 'Plugin starter generator'),
        t('为 npm 或 GitHub 插件生成带检查脚本的示例。', 'Generate a starter with verification scripts for an npm or GitHub plugin.')],
      ['plug', 'plugins', t('插件目录', 'Plugin directory'),
        t('按来源、关键词或类别筛选社区目录快照。', 'Filter the community directory snapshot by source, keyword or category.'), base],
      ['shield', 'compatibility', t('插件兼容性', 'Plugin compatibility'),
        t('核对安装、工具发现和调用回执。', 'Review installation, tool discovery and call receipts.')],
    ]],
    ['knowledge', t('接入并评估知识库', 'Connect and evaluate knowledge'), [
      ['layers', 'knowledge-preview', t('统一知识库开发预览', 'Unified knowledge preview'),
        t('下载 Dify、RAGFlow 与自建 RAG 的接入示例。', 'Download Dify, RAGFlow and company RAG examples.')],
      ['book', 'quality', t('知识评测', 'Knowledge evaluation'),
        t('导入评测集，按读者与日期核对召回、版本和权限。', 'Import fixtures and check recall, revisions and access by reader and date.')],
      ['activity', 'knowledge', t('知识库验收台', 'Knowledge workbench'),
        t('切换客户和员工身份，核对可见范围。', 'Compare customer and staff access (Chinese UI).'), base],
    ]],
    ['deploy', t('试点、部署与验收', 'Pilot, deploy and verify'), [
      ['order', 'pilots', t('行业试点与连接器', 'Industry pilots and connectors'),
        t('从九个试点起步，接入飞书、Gitea、OpenAPI 或 PostgreSQL。', 'Start from nine pilots with Feishu, Gitea, OpenAPI or PostgreSQL.')],
      ['layers', 'deploy', t('私有化部署', 'Private deployment'),
        t('下载 Docker Compose 部署包，检查授权、隔离和持久化。', 'Download a Docker Compose kit and check grants, isolation and persistence.')],
      ['check', 'acceptance', t('企业验收', 'Enterprise checks'),
        t('查看本地报告和上线前必验项。', 'Review local reports and required production checks.')],
    ]],
  ]

  const wire = `<svg class="pg-wire" viewBox="0 0 400 28" preserveAspectRatio="none" aria-hidden="true"><path d="M200 0V6Q200 14 190 14H110Q100 14 100 22V28M200 6Q200 14 210 14H290Q300 14 300 22V28"/><circle cx="200" cy="6" r="2.8"/></svg>`
  const wireFlip = `<svg class="pg-wire flip" viewBox="0 0 400 28" preserveAspectRatio="none" aria-hidden="true"><path d="M200 0V6Q200 14 190 14H110Q100 14 100 22V28M200 6Q200 14 210 14H290Q300 14 300 22V28"/><circle cx="200" cy="6" r="2.8"/></svg>`

  const langInstallTabs = [
    {
      id: 'ts',
      label: 'TypeScript',
      runtime: 'Node.js 22+ host (24.22.3+/26.13.1+ DSH) · ' + core.source,
      desc: t(
        '安装核心 SDK 与统一 DSH Workspace（Studio），按子路径导入所需模块。',
        'Install the core SDK and unified DSH Workspace (Studio), then import only the subpaths you need.',
      ),
      cmd: `${core.install}\nnpx --no-install dsh-app console --demo`,
      links: [
        [home + 'docs/quickstart/', t('快速开始指南', 'Quickstart guide'), 'arrow'],
        [liveTagUrl, 'GitHub v' + npm.version, 'open'],
      ],
    },
    {
      id: 'guardrails',
      label: 'Guardrails',
      runtime: 'Node.js 22+ · Zero DSH dependency',
      desc: t(
        '独立写护栏包：不依赖核心 SDK 或 DSH，直接保护 Vercel AI SDK、LangGraph、Mastra、Dify 与 MCP 写工具。',
        'Standalone write-guardrail kernel with zero core/DSH dependency for Vercel AI SDK, LangGraph, Mastra, Dify, and MCP.',
      ),
      cmd: `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-guardrails@${npm.version}`,
      links: [
        [home + 'docs/guardrails-package/', t('护栏包指南', 'Guardrails guide'), 'arrow'],
        [home + 'docs/write-safe-conformance/', t('Write-Safe 自检', 'Write-Safe conformance'), 'arrow'],
      ],
    },
    {
      id: 'dsh',
      label: t('DSH 与插件 CI', 'DSH & Plugin CI'),
      runtime: 'Node.js ^24.22.3 || >=26.13.1 (DSH) · 22+ (CLI badge/matrix)',
      desc: t(
        '如需启用原生 DSH 插件与模型，按需安装 runtime-dsh；插件作者与 CI 可安装 plugin-kit。',
        'Add runtime-dsh for native DSH plugins/models, and plugin-kit for plugin testing and CI compatibility matrices.',
      ),
      cmd: `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-runtime-dsh@${npm.version}\nnpm install --save-dev --save-exact --ignore-scripts @yuhangwu97/dsh-app-plugin-kit@${npm.version}`,
      links: [
        [home + 'docs/size-budget/', t('安装体积预算', 'Install size budget'), 'arrow'],
        [home + 'docs/plugin-kit/', t('plugin-kit 指南', 'Plugin-kit guide'), 'arrow'],
      ],
    },
    ...(npm.clientVersion ? [{
      id: 'browser',
      label: t('浏览器', 'Browser'),
      runtime: 'ESM · ' + browser.source,
      desc: t('已有网关时，前端只需安装零运行时依赖的轻量客户端。', 'Connect to an existing gateway with a standalone client that has no runtime dependencies.'),
      cmd: browser.install,
      links: [
        [home + 'docs/light-client/', t('轻量客户端指南', 'Browser client guide'), 'arrow'],
        [home + 'docs/refund/', t('完整退款示例', 'Refund example'), 'arrow'],
        [browser.url, browser.source + ' v' + npm.clientVersion, 'open'],
      ],
    }] : []),
    {
      id: 'go',
      label: 'Go 1.22+',
      runtime: 'Go Module · In-Process + Gateway',
      desc: t(
        '通过官方 Go 模块支持进程内本地执行与 HTTP/SSE 网关双模式，内置强类型 Principal、并发工作流与重试语义。',
        'Install the official Go SDK for both in-process local execution and the trusted HTTP/SSE gateway, with typed principals and SSE streaming.',
      ),
      cmd: `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v${goVersion}`,
      links: [
        [home + 'docs/go/', t('Go 接入文档', 'Go SDK guide'), 'arrow'],
        [github + '/tree/clients/go/v' + goVersion + '/clients/go', 'clients/go/v' + goVersion, 'open'],
      ],
    },
    {
      id: 'py',
      label: 'Python 3.10+',
      runtime: 'Python · In-Process + Gateway',
      desc: t(
        '从发行标签安装 Python 客户端，支持进程内直调和同步、异步 HTTP/SSE。下方历史预览版 Wheel 仅用于历史快照。',
        'Install from the release tag for in-process execution and sync or async HTTP/SSE. The historical preview wheel below is for legacy snapshots.',
      ),
      cmd: `python3 -m pip install "dsh-app-sdk @ git+${github}.git@v${pythonVersion}#subdirectory=clients/python"`,
      links: [
        [github + '/tree/v' + pythonVersion + '/clients/python', 'GitHub v' + pythonVersion, 'open'],
        [home + 'docs/python/', t('Python 接入文档', 'Python guide'), 'arrow'],
      ],
    },
  ]

  return `<main class="wrap preview-page" id="main">
  <section class="pg-hero" aria-labelledby="pg-hero-title">
    <div class="pg-hero-copy">
      <div class="pg-eyebrow">${icon('rocket')} <span>DSH App SDK v${npm.version} · ${t('交互实验室', 'Interactive Playground')}</span></div>
      <h1 id="pg-hero-title">${t('在线演练与实验室', 'Playground & Interactive Lab')}</h1>
      <p>${t('在浏览器直接试跑并行的退货工作流与写操作护栏（鉴权、审批挂起、幂等键与断线对账），并一站式体验生成模板、插件检查与 0.14.0 全家桶安装。', 'Run parallel workflows and write guardrails (authorization, approval suspension, idempotency keys, and lost-reply reconciliation) in your browser, plus template builders, plugin tools, and 0.14.0 installs.')}</p>
      ${pageTourLinks(c, 'preview/')}
    </div>
    <nav class="pg-jump" aria-label="${t('本页导航', 'On this page')}">
      <a href="#trial">${t('工作流演练', 'Workflow')}</a>
      <a href="#guardrail-sim">${t('写护栏演练', 'Write Guardrail')}</a>
      <a href="#labs">${t('实验室工具', 'Lab tools')}</a>
      <a href="#receipts">${t('插件回执', 'Plugin receipts')}</a>
      <a href="#downloads">${t('0.14.0 安装', 'Install 0.14.0')}</a>
    </nav>
  </section>

  <section class="pg-shell" id="trial" aria-labelledby="pg-trial-title">
    <div class="pg-topbar">
      <h2 id="pg-trial-title" class="pg-title-chip">${icon('workflow')} <span>${t('退货工作流', 'Returns workflow')}</span></h2>
      <div class="pg-topbar-right">
        <span id="pg-status" class="pg-status-readout pg-nums" role="status">${t('就绪 · 合成订单', 'Ready · sample orders')}</span>
        <button type="button" id="pg-reset" class="pg-btn-ghost">${icon('refresh')}<span>${t('重置', 'Reset')}</span></button>
        <button type="button" id="pg-run" class="pg-btn-run">${icon('play')}<span>${t('运行工作流', 'Run workflow')}</span></button>
      </div>
    </div>

    <div class="pg-split">
      <div class="pg-pane-left">
        <div>
          <h3 class="pg-block-label" id="pg-scenarios-title">${t('选择场景', 'Choose a scenario')}</h3>
          <div class="pg-presets" role="group" aria-labelledby="pg-scenarios-title">
            ${presets
              .map(
                (p, i) => `<button type="button" class="pg-preset" data-pg-scenario="${p.id}" data-kind="${p.kind}" aria-pressed="${i === 0}">
                  <strong>${p.title}</strong>
                  <small>${p.desc}</small>
                </button>`,
              )
              .join('')}
          </div>
        </div>

        <div>
          <h3 class="pg-block-label">${t('运行参数', 'Run parameters')}</h3>
          <div class="pg-controls">
            <div class="pg-control-group">
              <span id="pg-control-user">${t('调用身份', 'Principal')}</span>
              <div class="pg-seg" role="group" aria-labelledby="pg-control-user">
                <button type="button" data-pg-user="lin" aria-pressed="true">lin</button>
                <button type="button" data-pg-user="other" aria-pressed="false">other</button>
                <button type="button" data-pg-user="invalid" aria-pressed="false">${t('无效', 'empty')}</button>
              </div>
            </div>
            <div class="pg-control-group">
              <span id="pg-control-order">${t('订单', 'Order')}</span>
              <div class="pg-seg" role="group" aria-labelledby="pg-control-order">
                <button type="button" data-pg-order="A41" aria-pressed="true">A41 · ${t('3 天', '3d')}</button>
                <button type="button" data-pg-order="B12" aria-pressed="false">B12 · ${t('9 天', '9d')}</button>
              </div>
            </div>
            <div class="pg-control-group">
              <span id="pg-control-fault">${t('故障注入', 'Fault')}</span>
              <div class="pg-seg" role="group" aria-labelledby="pg-control-fault">
                <button type="button" data-pg-fault="none" aria-pressed="true">${t('正常', 'None')}</button>
                <button type="button" data-pg-fault="busy" aria-pressed="false">BUSY 2×</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="pg-pane-right">
        <div class="pg-dag-stage">
          <div class="pg-prompt-row">
            <div class="pg-prompt-pill">${icon('user')}<span id="pg-prompt">${t('订单 A41 还能退货吗？', 'Can I still return order A41?')}</span></div>
            <span id="pg-principal" class="pg-principal-chip">tenant: shop · user: lin</span>
          </div>
          ${wire}
          <div class="pg-dag-parallel">
            <article class="pg-node" data-pg-node="policy" data-status="succeeded">
              <div class="pg-node-head">
                <span class="pg-node-title">${icon('book')}<span>${t('政策检索', 'Policy lookup')}</span></span>
                <span class="pg-node-badges">
                  <span class="pg-node-attempt pg-nums" data-pg-attempt="policy" hidden>1×</span>
                  <span class="pg-node-state" data-pg-state="policy">SUCCEEDED</span>
                </span>
              </div>
              <strong class="pg-node-value" data-pg-val="policy">${t('签收后 7 天内可退', '7-day return window')}</strong>
              <div class="pg-bar"><i data-pg-bar="policy" style="width: 58%"></i></div>
              <div class="pg-node-foot">
                <span>knowledge.search</span>
                <span class="pg-nums" data-pg-ms="policy">150 ms</span>
              </div>
            </article>

            <article class="pg-node" data-pg-node="delivery" data-status="succeeded">
              <div class="pg-node-head">
                <span class="pg-node-title">${icon('order')}<span>${t('订单查询', 'Order lookup')}</span></span>
                <span class="pg-node-badges">
                  <span class="pg-node-attempt pg-nums" data-pg-attempt="delivery" hidden>1×</span>
                  <span class="pg-node-state" data-pg-state="delivery">SUCCEEDED</span>
                </span>
              </div>
              <strong class="pg-node-value" data-pg-val="delivery">${t('已签收 3 天', 'Delivered 3 days ago')}</strong>
              <div class="pg-bar"><i data-pg-bar="delivery" style="width: 100%"></i></div>
              <div class="pg-node-foot">
                <span>orders.lookup</span>
                <span class="pg-nums" data-pg-ms="delivery">260 ms</span>
              </div>
            </article>
          </div>
          ${wireFlip}
          <article class="pg-node pg-node-draft" data-pg-node="draft" data-status="succeeded">
            <div class="pg-node-head">
              <span class="pg-node-title">${icon('workflow')}<span>${t('回复草稿', 'Reply draft')}</span></span>
              <span class="pg-node-badges">
                <span class="pg-node-attempt pg-nums" data-pg-attempt="draft" hidden>1×</span>
                <span class="pg-node-state" data-pg-state="draft">SUCCEEDED</span>
              </span>
            </div>
            <strong class="pg-node-value" data-pg-val="draft">${t('还可在 4 天内申请退货', '4 days left to request a return')}</strong>
            <div class="pg-bar"><i data-pg-bar="draft" style="width: 12%"></i></div>
            <div class="pg-node-foot">
              <span>rules.evaluateReturnWindow</span>
              <span class="pg-nums" data-pg-ms="draft">1 ms</span>
            </div>
          </article>
        </div>

        <div class="pg-inspector" data-tabs>
          <div class="pg-inspector-tabs" role="tablist" aria-label="${t('运行结果检查器', 'Execution output inspector')}">
            <button type="button" role="tab" id="pg-out-tab-result" aria-controls="pg-out-panel-result" aria-selected="true" tabindex="0">${icon('check')}<span>${t('结果与引用', 'Result')}</span></button>
            <button type="button" role="tab" id="pg-out-tab-trace" aria-controls="pg-out-panel-trace" aria-selected="false" tabindex="-1">${icon('activity')}<span>${t('追踪与回执', 'Trace')}</span></button>
            <button type="button" role="tab" id="pg-out-tab-security" aria-controls="pg-out-panel-security" aria-selected="false" tabindex="-1">${icon('shield')}<span>${t('权限检查', 'Access checks')}</span></button>
          </div>

          <section class="pg-inspector-panel" role="tabpanel" id="pg-out-panel-result" aria-labelledby="pg-out-tab-result">
            <div id="pg-verdict" class="pg-verdict" data-tone="ok">
              <span class="pg-verdict-icon" aria-hidden="true">${icon('check')}</span>
              <div class="pg-verdict-body">
                <strong id="pg-verdict-title">${t('订单 A41 符合退货条件，剩余 4 天可申请', 'Order A41 is eligible · 4 days remaining')}</strong>
                <p id="pg-verdict-desc">${t('本人订单 A41 已签收 3 天，政策允许签收后 7 天内退货。两个只读分支并行完成，草稿已附带政策版本引用。', 'Order A41 arrived 3 days ago within the 7-day policy window. Both read nodes ran in parallel and the draft cites the verified policy revision.')}</p>
              </div>
            </div>

            <div class="pg-citation-card">
              <div class="pg-citation-head">
                <button type="button" id="pg-cite-btn" class="pg-cite-btn" aria-pressed="true">${icon('book')}<span>returns#p1 · rev 1</span></button>
                <span id="pg-cite-meta" class="pg-cite-meta pg-nums">${t('规则：7 天 − 3 天 = 剩余 4 天', 'Rule: 7d − 3d = 4d remaining')}</span>
              </div>
              <blockquote id="pg-cite-quote" class="pg-cite-quote" data-highlighted="true">“Returns are accepted within 7 days of delivery.”</blockquote>
            </div>

            <div class="pg-panel-foot">
              <a href="${home}articles/workflows/">${t('阅读并行、重试与恢复', 'Read about retries and recovery')} ${icon('arrow')}</a>
            </div>
          </section>

          <section class="pg-inspector-panel" role="tabpanel" id="pg-out-panel-trace" aria-labelledby="pg-out-tab-trace" hidden>
            <div class="pg-trace-wrap">
              <table class="pg-trace-table">
                <thead>
                  <tr>${t(['节点', '状态', '尝试', '耗时'], ['Step', 'Status', 'Tries', 'Time']).map((h) => `<th scope="col">${h}</th>`).join('')}</tr>
                </thead>
                <tbody id="pg-trace-body"></tbody>
              </table>
            </div>
            <div class="snippet pg-receipt-json">
              <div><span>${t('回执 JSON', 'Receipt JSON')}</span><button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
              <pre tabindex="0"><code id="pg-receipt-code">{}</code></pre>
            </div>
          </section>

          <section class="pg-inspector-panel" role="tabpanel" id="pg-out-panel-security" aria-labelledby="pg-out-tab-security" hidden>
            <div id="pg-sec-list" class="pg-sec-list"></div>
            <div class="pg-panel-foot">
              <a href="${home}docs/isolation-check/">${t('查看隔离测试报告', 'Isolation verification')} ${icon('arrow')}</a>
            </div>
          </section>
        </div>
      </div>
      <div class="pg-codebox" data-tabs>
        <div class="pg-code-head">
          <div role="tablist" aria-label="${t('三语言 SDK 代码视图', '3-language SDK code view')}">
            ${codeTabs
              .map(
                ([id, label], i) =>
                  `<button type="button" role="tab" id="pg-code-tab-${id}" aria-controls="pg-code-panel-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${label}</button>`,
              )
              .join('')}
          </div>
          <a class="pg-code-src" href="${github}/blob/main/site/demo.ts">site/demo.ts ${icon('open')}</a>
        </div>
        ${codeTabs
          .map(
            ([id, , lang, runtime, code], i) => `<section class="snippet" role="tabpanel" id="pg-code-panel-${id}" aria-labelledby="pg-code-tab-${id}"${i ? ' hidden' : ''}>
              <div><span>${runtime}</span><button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
              <pre tabindex="0"><code id="pg-code-${id}">${highlight(code, lang)}</code></pre>
            </section>`,
          )
          .join('')}
      </div>
    </div>
  </section>

  <section class="pg-section pg-guardrail-sim" id="guardrail-sim" aria-labelledby="pg-gr-title">
    <div class="pg-sec-head">
      <div>
        <h2 id="pg-gr-title">${t('写操作护栏演练：审批挂起、SoD 与断线对账', 'Write-Guardrail Simulator: Approvals, SoD & Reconciliation')}</h2>
        <p>${t('体验 DSH App SDK 与 @yuhangwu97/dsh-app-guardrails 的核心写入路径：鉴权 → 条件审批 → 业务幂等键 → 断线回执对账。', 'Explore the core write path shared by DSH App SDK and @yuhangwu97/dsh-app-guardrails: authorize → conditional approval → business key → reconcile.')}</p>
      </div>
      <a class="more" href="${home}docs/guardrails-package/">${t('查看护栏包指南', 'Guardrails package guide')} ${icon('arrow')}</a>
    </div>
    <div class="pg-gr-shell">
      <div class="pg-gr-controls" role="group" aria-label="${t('选择写护栏场景', 'Choose a guardrail scenario')}">
        <button type="button" class="pg-gr-btn" data-gr-case="auto" aria-pressed="true">
          <strong>${t('1. 小额直通 (auto)', '1. Below Threshold (auto)')}</strong>
          <small>${t('采购 ¥3,200 ≤ 5,000，鉴权通过后直接幂等写入 1 次', 'Amount $32 <= $50; authorizes and executes once')}</small>
        </button>
        <button type="button" class="pg-gr-btn" data-gr-case="approve" aria-pressed="false">
          <strong>${t('2. 大额审批通过 (approve)', '2. Manager Approval (approve)')}</strong>
          <small>${t('采购 ¥24,000 超阈值挂起，财务复核通过后写入 1 次', 'Amount $240 suspends; manager approves and executes once')}</small>
        </button>
        <button type="button" class="pg-gr-btn" data-gr-case="self_approve" aria-pressed="false">
          <strong>${t('3. 同人自批拦截 (SoD)', '3. Self-Approval Blocked (SoD)')}</strong>
          <small>${t('申请人尝试自己批准，被 SoD 策略拒绝（0 次写入）', 'Owner attempts self-review; blocked with DENIED (0 writes)')}</small>
        </button>
        <button type="button" class="pg-gr-btn" data-gr-case="lost_reply" aria-pressed="false">
          <strong>${t('4. 写入后断线对账 (reconcile)', '4. Lost Reply Reconcile')}</strong>
          <small>${t('ERP 已落单但回包丢失，reconcile 查回执不重复下单', 'ERP committed before drop; reconcile resolves receipt (1 write)')}</small>
        </button>
      </div>
      <div class="pg-gr-stage">
        <div class="pg-gr-steps" id="pg-gr-steps" aria-live="polite"></div>
        <div class="pg-gr-meta">
          <div class="pg-gr-stat"><span>writeCalls</span><strong id="pg-gr-writes" class="pg-nums">1</strong></div>
          <div class="pg-gr-stat"><span>receiptQueries</span><strong id="pg-gr-queries" class="pg-nums">0</strong></div>
          <div class="pg-gr-stat"><span>idempotencyKey</span><strong id="pg-gr-key" class="pg-nums">PO:Q-104</strong></div>
          <div class="pg-gr-stat"><span>status</span><strong id="pg-gr-status" class="pg-nums">COMPLETED</strong></div>
        </div>
        <div class="snippet pg-gr-json">
          <div><span id="pg-gr-summary">authorize → direct execute → receipt</span><button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
          <pre tabindex="0"><code id="pg-gr-output">{}</code></pre>
        </div>
      </div>
    </div>
  </section>

  <section class="pg-section" id="labs" aria-labelledby="pg-labs-title">
    <div class="pg-sec-head">
      <div>
        <h2 id="pg-labs-title">${t('实验室工具', 'Lab tools')}</h2>
        <p>${t('0.14.0 重点专题：', '0.14.0 highlights: ')}<a href="${home}docs/erp-integration-30min/">${t('30 分钟接 ERP（procurement-feishu）', 'ERP in 30 min')}</a> · <a href="${home}docs/eval/">${t('Eval 基准评测', 'Eval benchmarks')}</a> · <a href="${home}docs/studio/">${t('统一 DSH Workspace', 'Unified DSH Workspace')}</a></p>
      </div>
      <a class="more" href="${home}docs/enterprise-guide/">${t('企业接入与验收指南', 'Enterprise integration guide')} ${icon('arrow')}</a>
    </div>
    <div class="pg-lab-groups">
      ${labs.map(([id, title, tools]) => `<section class="pg-lab-group" aria-labelledby="pg-labs-${id}">
        <h3 id="pg-labs-${id}">${title}</h3>
        <ul role="list">${tools.map(([image, key, name, description, root = home]) => `<li>
          <a class="pg-lab-card" href="${root}preview/${key}/">
            <span class="pg-lab-icon">${icon(image)}</span>
            <div><h4>${name}</h4><p>${description}</p></div>
            ${icon('arrow')}
          </a>
        </li>`).join('')}</ul>
      </section>`).join('')}
    </div>
  </section>

  <section class="pg-section" id="receipts" aria-labelledby="pg-receipts-title">
    <div class="pg-sec-head">
      <div>
        <h2 id="pg-receipts-title">${t('社区插件历史回执', 'Community plugin receipts')}</h2>
        <p>${t('展开记录，核对插件版本、调用参数和原始返回值。', 'Expand a recorded call to inspect its pinned version, arguments and raw output.')}</p>
      </div>
      <a class="more" href="${base}assets/community-checks.json">${t('原始 JSON 数据', 'Raw JSON')} ${icon('open')}</a>
    </div>

    <div class="pg-receipt-meta-bar">
      <span><time datetime="${c.communityDate}">${c.communityDate}</time> · ${receipts.calls.length} ${t('次实测调用', 'verified calls')}</span>
      <a href="${base}preview/plugins/offline.html">${t('离线插件目录快照', 'Offline directory snapshot')}</a>
      <a href="${home}preview/compatibility/#release">SDK ${version} ${t('兼容性报告', 'compatibility report')}</a>
    </div>

    <div class="pg-receipts-grid">
      ${receipts.calls
        .map(
          (call) => `<details class="pg-receipt">
            <summary>
              <span class="pg-receipt-chev" aria-hidden="true">${icon('down')}</span>
              <code class="pg-receipt-tool">${esc(call.tool)}</code>
              <span class="pg-receipt-pkg">${esc(call.selector.split('#')[0])}</span>
            </summary>
            <div class="pg-receipt-body">
              <div class="pg-receipt-kv">
                <div class="pg-receipt-cell">
                  <small>${t('固定选择器', 'Pinned selector')}</small>
                  <pre tabindex="0">${esc(call.selector)}</pre>
                </div>
                <div class="pg-receipt-cell">
                  <small>${t('调用参数', 'Arguments')}</small>
                  <pre tabindex="0">${esc(JSON.stringify(call.args, null, 2))}</pre>
                </div>
                <div class="pg-receipt-cell full">
                  <small>${t('原始返回', 'Raw output')}</small>
                  <pre tabindex="0">${esc(call.text)}</pre>
                </div>
              </div>
              <div class="pg-receipt-actions">
                <a class="more" href="${home}preview/connect/#${encodeURIComponent(call.selector)}">${t('生成该插件示例项目', 'Generate starter project')} ${icon('arrow')}</a>
              </div>
            </div>
          </details>`,
        )
        .join('')}
    </div>
    <p class="pg-section-link"><a class="more" href="${home}articles/plugins/">${t('复现插件调用', 'Reproduce a plugin call')} ${icon('arrow')}</a></p>
  </section>

  <section class="pg-section" id="downloads" aria-labelledby="pg-downloads-title">
    <div class="pg-sec-head">
      <div>
        <h2 id="pg-downloads-title">${t('安装与下载', 'Install and download')}</h2>
      </div>
      <a class="more" href="${home}docs/distribution/">${t('各语言安装与校验说明', 'Full installation guide')} ${icon('arrow')}</a>
    </div>

    <div class="pg-downloads-grid">
      <div class="downloads install-card pg-install-panel">${sdkInstall(c)}</div>

      <div class="pg-lang-install" data-tabs>
        <div class="pg-lang-head">
          <h3>${t('按语言安装', 'Install by language')}</h3>
        </div>
        <div class="pg-lang-tabs" role="tablist" aria-label="${t('选择编程语言', 'Select programming language')}">
          ${langInstallTabs
            .map(
              (item, i) =>
                `<button type="button" role="tab" id="pg-dl-tab-${item.id}" aria-controls="pg-dl-panel-${item.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${item.label}</button>`,
            )
            .join('')}
        </div>
        ${langInstallTabs
          .map(
            (item, i) => `<div class="pg-lang-panel" role="tabpanel" id="pg-dl-panel-${item.id}" aria-labelledby="pg-dl-tab-${item.id}"${i ? ' hidden' : ''}>
              <p>${item.desc}</p>
              <div class="snippet">
                <div><span>${item.runtime}</span><button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
                <pre tabindex="0"><code>${esc(item.cmd)}</code></pre>
              </div>
              <div class="pg-lang-links">
                ${item.links.map(([href, label, ic]) => `<a class="more" href="${href}">${label} ${icon(ic)}</a>`).join('')}
              </div>
            </div>`,
          )
          .join('')}
      </div>
    </div>

    <div class="pg-archives-card">
      <div class="pg-archives-top">
        <h3>${t('历史预览快照', 'Historical preview snapshot')} <a href="${release}">${version} ${icon('open')}</a></h3>
        <a class="more" href="${liveTagUrl}">${t('查看 v' + npm.version + ' 正式版', 'View v' + npm.version + ' release')} ${icon('open')}</a>
      </div>
      <p>${t('上方在线生成器与离线插件目录快照固定于历史归档', 'Browser-generated starters and offline directory snapshots above remain pinned to')} <code>${version}</code>${t('；正式业务项目请直接安装上方 0.14.0 npm 包，并在上线前执行：', '. For production apps, install the 0.14.0 npm packages above and run:')} <a href="${home}docs/production/">${t('六项生产验收', 'Production checks')}</a></p>
      <nav class="pg-archives-nav" aria-label="${t('下载发行归档', 'Release downloads')}">
        ${[
          ['Node.js · TGZ', download + archiveName(suffix)],
          ['Python · WHL', download + whlName],
          ['Go · v' + goVersion, home + 'docs/go/'],
          ['SHA256SUMS', download + 'SHA256SUMS'],
        ]
          .map(
            ([label, url]) =>
              `<a class="btn" href="${url}">${label} ${icon(url.startsWith(download) ? 'download' : 'arrow')}</a>`,
          )
          .join('')}
      </nav>
    </div>
  </section>

  <script type="module" src="${base}assets/preview.js"></script>
</main>`
}
