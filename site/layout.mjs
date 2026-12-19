import { apiPages, homeExamples, sdkLanguages } from './content.mjs'
import { pluginFinder } from './plugin-finder.mjs'

const icons = {
  search: 'M20 20l-5-5M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  next: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  open: 'M6 18 18 6M7 6h11v11',
  play: 'M6 4v16l14-8z',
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
}) {
  const isApi = apiPages.some(([key]) => path === 'docs/' + key + '/')
  const links = [
    ['docs/', t('文档', 'Docs'), path.startsWith('docs/') && !isApi],
    ['preview/connect/', t('DSH 插件', 'DSH plugins'), path === 'preview/connect/'],
    ['preview/', t('在线体验', 'Playground'), path.startsWith('preview/') && path !== 'preview/connect/'],
    ['docs/reference/', 'API', isApi],
    ['articles/', t('技术文章', 'Articles'), path.startsWith('articles/')],
  ]
  const label = t('搜索文档', 'Search docs')
  const brand = `<a class="brand" href="${home}"><img src="${base}assets/icon.svg" width="32" height="32" alt=""><span>DSH App SDK</span></a>`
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
<script>try{const s=localStorage.getItem('dsh-app-theme');document.documentElement.dataset.theme=s||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch{}</script>
<link rel="stylesheet" href="${base}assets/site.css">
${path === '' ? '<link rel="stylesheet" href="' + base + 'assets/home.css">' : ''}
${path === 'preview/' ? '<link rel="stylesheet" href="' + base + 'assets/preview.css">' : ''}
${path.startsWith('docs/') ? '<link rel="stylesheet" href="' + base + 'assets/docs.css">' : ''}
<script type="module" src="${base}assets/site.js"></script></head>
<body>
<a class="skip" href="#main">${t('跳到正文', 'Skip to content')}</a>
<header><div class="top wrap${path === '' ? ' compact' : ''}">
${brand}
<nav id="topnav" aria-label="${t('主导航', 'Primary')}">${links.map(([url, text, current]) => `<a href="${home + url}"${current ? ' aria-current="page"' : ''}>${text}</a>`).join('')}</nav>
<div class="actions"><button id="search" type="button" aria-label="${label}">${icon('search')}<span>${label}</span><kbd>⌘ K</kbd></button>
<a class="locale" href="${other + path}" aria-label="${t('Switch to English', '切换到中文')}">${t('EN', '中')}</a>
<button id="theme" type="button" aria-label="${t('切换明暗主题', 'Toggle color theme')}"><span class="theme-sun">${icon('sun')}</span><span class="theme-moon">${icon('moon')}</span></button>
<a class="gh-link" href="${github}" aria-label="GitHub">${githubMark}</a>
<button class="mobile" id="menu" type="button" aria-label="${t('导航', 'Navigation')}" aria-controls="topnav" aria-expanded="false">${icon('menu')}</button></div>
</div></header>
${body}
<footer class="site-footer"><div class="wrap compact footer-grid">
  <div class="footer-brand">
    ${brand}
    <p>${t('基于 DeepSeek Harness 的开源 SDK。复用社区插件，把智能体接入现有业务。', 'An open-source SDK for building agents with DeepSeek Harness, community plugins and your own APIs.')}</p>
    <div class="footer-meta"><span>${t('独立社区项目', 'Independent community project')}</span><span>·</span><a href="${github}/blob/main/LICENSE">MIT License</a><span>·</span><a href="${release}">${t('模板预览包', 'Template preview')} ${version}</a></div>
  </div>
  <div class="footer-col">
    <h4>${t('开发资源', 'Documentation')}</h4>
    <a href="${home}docs/">${t('文档首页', 'Documentation home')}</a>
    <a href="${home}docs/quickstart/">${t('快速开始', 'Quickstart')}</a>
    <a href="${home}docs/enterprise/">${t('企业部署', 'Deployment')}</a>
    <a href="${home}docs/reference/">${t('SDK 方法速查', 'SDK method index')}</a>
    <a href="${home}docs/api/">${t('OpenAPI 接口参考', 'API Reference')}</a>
    <a href="${home}docs/community/">${t('复用 DSH 插件', 'Reuse DSH plugins')}</a>
    <a href="${home}articles/">${t('技术文章', 'Engineering Notes')}</a>
  </div>
  <div class="footer-col">
    <h4>${t('安全与生产', 'Security & Ops')}</h4>
    <a href="${home}docs/isolation-check/">${t('凭据与进程隔离', 'Security & Isolation')}</a>
    <a href="${home}docs/production/">${t('六项生产验收', 'Production Checks')}</a>
    <a href="${home}docs/audit/">${t('审计与业务回执', 'Audit Journal')}</a>
    <a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise Guide')}</a>
  </div>
  <div class="footer-col">
    <h4>${t('社区与源码', 'Community')}</h4>
    <a href="${github}">GitHub ${icon('open')}</a>
    <a href="${github}/releases/tag/v${npm.version}">${t('SDK 正式版', 'SDK release')} (v${npm.version})</a>
    <a href="${github}/issues">${t('问题反馈与贡献', 'Issues & Contributing')}</a>
    <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness ${icon('open')}</a>
  </div>
</div></footer>
<dialog id="find" aria-label="${label}"><div class="find-box">${icon('search')}<input id="query" type="search" aria-label="${label}" placeholder="${t('搜索文档、文章和 API', 'Search docs, articles and APIs')}" maxlength="100" autocomplete="off"><button type="button" aria-label="${t('关闭', 'Close')}">${icon('close')}</button></div>
<div id="matches" aria-live="polite"></div></dialog>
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

export function articleCard(c, item, i) {
  const { t, home, esc } = c
  const variant = (i + Math.floor(i / 3)) % 3
  const readTime = item.readTime ? `<span class="article-time">${esc(t(...item.readTime))}</span>` : ''
  return `<a class="article-card c${variant}" href="${home}articles/${item.id}/"><div class="art" aria-hidden="true">${illustration(variant)}</div><div class="article-meta"><span class="article-topic">${esc(t(...item.topic))}</span><span class="article-meta-right">${readTime}${icon('arrow')}</span></div><h3>${esc(t(...item.title))}</h3><p>${esc(t(...item.blurb))}</p></a>`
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
  const count = articles.length
  return `<main class="wrap compact" id="main"><div class="intro"><span class="eyebrow">ENGINEERING / DSH · ${count} ${t('篇深潜', 'DEEP DIVES')}</span><h1>${t('技术文章', 'Engineering notes')}</h1><p>${t('沿着具体工程问题读源码：覆盖零信任运行时、TOCTOU 撤权、PostgreSQL FORCE RLS、持久化对账、5 层架构治理与多语言可观测性。', 'Explore the source code behind concrete engineering problems: zero-trust runtime, TOCTOU revocation, PostgreSQL FORCE RLS, durable receipts, 5-layer governance and polyglot observability.')}</p></div><div class="article-grid">${articles.map((a, i) => articleCard(c, a, i)).join('')}</div></main>`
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
  const target = npm.published
    ? '@yuhangwu97/dsh-app-sdk@' + npm.version
    : `${github}/releases/download/v${npm.version}/${archiveName(npm.version)}`
  return { source: npm.published ? 'npm' : 'GitHub Release', install: 'npm install --save-exact --ignore-scripts ' + target }
}

export function sdkInstall({ t, home, github, version, npm }) {
  const pkg = '@yuhangwu97/dsh-app-sdk'
  const pin = pkg + '@' + npm.version
  let instructions,
    commands,
    downloads = ''
  if (npm.published) {
    instructions = `<a href="https://www.npmjs.com/package/${pkg}/v/${npm.version}">${pin} ${icon('open')}</a> · ${t('已发布到 npm。以下命令固定安装此版本。', 'Published on npm. These commands pin this version.')}`
    commands = 'npm install --save-exact --ignore-scripts ' + pin + '\nnpx --no-install dsh-app console --demo'
  } else if (version === 'v' + npm.version) {
    const download = github + '/releases/download/' + version + '/'
    const file = archiveName(npm.version)
    instructions = `GitHub Releases · ${version} · ${t('npm 待发布。下载到项目目录，核对 SHA-256 后安装。', 'npm publication pending. Download the archive into your project, verify its SHA-256 and run these commands.')}`
    downloads = `<nav><a class="btn primary" href="${download + file}">${icon('download')}${t('下载 Node.js 安装包', 'Download Node.js SDK')} · TGZ</a>
    <a class="btn" href="${download}SHA256SUMS">SHA256SUMS ${icon('download')}</a></nav>`
    commands = 'npm install --ignore-scripts ./' + file + '\nnpx --no-install dsh-app console --demo'
  } else {
    instructions = `<a href="${github}/tree/${npm.sourceCommit}">${t('源码', 'Source')} v${npm.version} · ${npm.sourceCommit.slice(0, 7)}</a> · ${t('npm 待发布。可下载官网安装包，或用以下命令从固定提交构建。', 'npm publication pending. Download the rolling SDK or build this pinned revision.')}`
    downloads = `<nav><a class="btn primary" href="https://yuhangwu97.github.io/dsh-app-sdk/downloads/${archiveName(npm.version)}">${icon('download')}${t('下载官网滚动包', 'Download rolling SDK')} · TGZ</a>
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
  <div class="snippet"><div><span>Node.js 24.9+</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>${commands}</code></pre></div>
  <p>${t('打开终端输出的本机地址，使用合成数据体验审批、预算和验收报告。', 'Open the printed loopback URL to explore approvals, budgets and reports with synthetic data.')} <a href="${home}docs/console/">${t('控制台接入指南', 'Console guide')}</a></p>`
}

function editor({ t, home, highlight }) {
  const examples = homeExamples(t)
  const tabs = examples.map(({ id }, i) =>
    `<button type="button" role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><span aria-hidden="true">JS</span> ${id}.mjs</button>`,
  )
  const panels = examples.map(({ id, doc, code, hint, link }, i) =>
    `<section class="snippet" role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}"${i ? ' hidden' : ''}>
      <pre tabindex="0"><span aria-hidden="true">${code.split('\n').map((_, n) => n + 1).join('\n')}</span><code>${highlight(code, 'js')}</code></pre>
      <div>
        <button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button>
        <span>${hint}</span>
        <a href="${home}docs/${doc}/">${link} ${icon('arrow')}</a>
      </div>
    </section>`,
  )
  return `<div class="sdk-editor" data-tabs>
    <div role="tablist" aria-label="${t('Node.js 示例', 'Node.js examples')}">${tabs.join('')}</div>
    ${panels.join('')}
  </div>`
}

function languageBar({ home, t }) {
  const links = sdkLanguages.map(([slug, name, runtime]) =>
    `<a href="${home}docs/${slug}/"><strong>${name} ${icon('open')}</strong><span>${runtime}</span></a>`,
  )
  return `<nav class="sdk-languages" aria-label="${t('按语言查看文档', 'SDK guides by language')}">
    <div class="wrap compact">${links.join('')}</div>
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
      tab: t('安全边界', 'Security Boundary'),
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
      tab: t('5 层依赖', '5-Layer Dependencies'),
      file: 'layers-architecture.svg',
      width: 1200,
      height: 724,
      alt: t(
        'DSH App SDK 5 层严格单向依赖架构图（119 模块 · 580 内部导入 · 0 循环依赖）',
        'DSH App SDK strict 5-layer unidirectional architecture diagram (119 modules, 580 internal imports, 0 cycles)',
      ),
      meta: t(
        'npm run check:layers · 119 个模块 · 580 条内部导入 · 0 循环依赖 · 按层子路径导出',
        'npm run check:layers · 119 modules · 580 internal imports · 0 cycles · modular subpath exports',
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
    <div class="wrap compact sdk-section">
      <div class="sdk-heading">
        <div>
          <span class="arch-kicker">ARCHITECTURE · OVERVIEW, ZERO-TRUST &amp; 5-LAYER CI GATE</span>
          <h2 id="arch-title">${t('系统架构总览、零信任边界与 5 层依赖', 'System overview, zero-trust boundary & 5-layer graph')}</h2>
          <p>${t('从多语言 SDK 到受信任宿主网关与企业资产层一目了然；模型密钥、数据库凭据与 TOCTOU 授权校验始终留在宿主进程，119 个模块严格遵循 5 层单向依赖（0 循环依赖）。', 'See the full architecture from multi-language SDKs to the trusted host gateway and enterprise assets; model keys, database credentials, and mid-flight TOCTOU checks stay strictly inside the host across 119 modules with zero cycles.')}</p>
        </div>
        <a class="more" href="${home}docs/architecture/">${t('查看架构设计与 ADR', 'Architecture & ADRs')} ${icon('arrow')}</a>
      </div>
      <div class="arch-stage" data-tabs>
        <div role="tablist" aria-label="${t('架构视图切换', 'Architecture diagrams')}">${tabs.join('')}</div>
        ${panels.join('')}
      </div>
      <nav class="jump" aria-label="${t('架构与安全文档', 'Architecture and security guides')}">
        ${guide('docs/architecture/', '架构设计与 5 项 ADR', 'Architecture & 5 ADRs')}
        ${guide('docs/isolation-check/', '凭据与进程隔离测试', 'Credential & worker isolation')}
        ${guide('docs/tenant-gateway/', '多租户网关与 TOCTOU', 'Tenant gateway & TOCTOU')}
        ${guide('docs/postgres/', 'PostgreSQL FORCE RLS', 'PostgreSQL FORCE RLS')}
      </nav>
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
(read -rs -p "Local workbench token: " token &amp;&amp; DSH_SESSION_TOKEN="$token" npm start)`
  return `<section id="install" class="wrap compact sdk-section sdk-split sdk-workbench">
    <div>
      <h2>${t('启动企业工作台', 'Run the enterprise workbench')}</h2>
      <p>${t('在同一个工作空间里管理对话、检索手册、对照引用。下载完整项目，或用 CLI 生成可改造的 DeepSeek Harness 前端和 Node.js 网关。', 'Search your handbook, manage conversations and inspect sources side by side. Download the project or generate the editable DeepSeek Harness UI and Node.js gateway with the CLI.')}</p>
      <a href="${base}assets/enterprise-workbench.png"><img loading="lazy" src="${base}assets/enterprise-workbench.png" width="1440" height="900" alt="${t('企业工作台运行截图', 'Enterprise workbench screenshot')}"></a>
      <div class="buttons">
        <a class="btn primary" href="${downloads}dsh-workspace.zip">${icon('download')}${t('下载工作空间', 'Get workspace')} · ZIP</a>
        <a class="btn" href="${downloads}dsh-workspace.zip.sha256">SHA-256</a>
      </div>
      <p>${t('解压并安装依赖后，运行', 'After installing dependencies, run')} <code>npm run studio</code> ${t('体验', 'to explore the')} <a href="${home}docs/studio/">${t('应用市场、Agent 编排与多租户管理', 'app market, Agent editor and tenant settings')}</a>${t('。', '.')}</p>
    </div>
    <div class="downloads">
      <p><strong>v${npm.version} · ${core.source}</strong> · ${t('下方 TGZ 是 main 滚动构建，按提交号和 SHA-256 核对。', 'The TGZ below is a rolling build of main. Check the commit and SHA-256.')}</p>
      <nav><a class="btn" href="${downloads + file}">${icon('download')}${t('下载 SDK', 'Get SDK')} · TGZ</a>
      <a class="btn" href="${downloads}SHA256SUMS">SHA-256</a><a class="btn" href="${downloads}SOURCE_COMMIT">Commit</a></nav>
      <div class="snippet"><div><span>Node.js 24.9+ · Bash</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code>${commands}</code></pre></div>
      <p>${t('在空目录运行。提示时输入随机生成的 64 位十六进制令牌。打开终端显示的地址，用同一令牌连接后搜索“报销”。', 'Run in an empty directory. Enter a random 64-character hex token when prompted. Open the printed URL, connect with the same token and search for “expenses”.')}</p>
      <nav class="jump"><a href="${home}docs/studio-deploy/">${t('Docker 部署', 'Docker setup')} ${icon('arrow')}</a><a href="${home}docs/quickstart/">${t('接入指南', 'Quickstart')} ${icon('arrow')}</a><a href="${github}/tree/main/apps/enterprise-web">${t('前端源码', 'UI source')} ${icon('open')}</a><a href="#console">${t('固定版控制台', 'Pinned console')} ${icon('down')}</a></nav>
    </div>
  </section>`
}

export function landing(c) {
  const browser = browserDistribution(c)
  const { t, home, base, github, npm } = c
  const guide = (path, zh, en) => `<a href="${home + path}">${t(zh, en)} ${icon('arrow')}</a>`
  return `<main id="main" class="sdk-home">
  <section class="sdk-intro" aria-labelledby="home-title">
    <div class="wrap compact sdk-split">
      <div class="sdk-copy">
        <a class="sdk-release" href="${github}/releases/tag/v${npm.version}">${icon('boxes')} v${npm.version} · ${npm.published ? t('已发布至 npm', 'Live on npm') : 'GitHub Release'} ${icon('next')}</a>
        <h1 id="home-title">${t('把 <em>AI Agent</em><br>接入现有业务', 'Build <em>AI agents</em><br>for your stack')}</h1>
        <p>${t('基于 DeepSeek Harness 的开源 SDK。让智能体调用你的业务 API、检索企业知识库，直接复用 DSH 社区插件。', 'An open-source SDK built on DeepSeek Harness. Connect agents to your APIs and knowledge bases, and reuse DSH community plugins.')}</p>
        <div class="buttons">
          <a class="btn primary" href="#install">${t('安装 SDK', 'Install SDK')} ${icon('arrow')}</a>
          <a class="btn" href="#plugins">${icon('plug')} ${t('探索插件', 'Explore plugins')}</a>
        </div>
      </div>
      ${editor(c)}
    </div>
  </section>
  ${languageBar(c)}
  ${npm.clientVersion ? `<section class="wrap compact sdk-section sdk-split sdk-workbench" id="browser">
    <div>
      <span class="eyebrow">v${npm.version} · ${t('办公智能体', 'OFFICE AGENT')}</span>
      <h2>${t('一个助手，连接六个业务场景', 'One agent for six business areas')}</h2>
      <p>${t('用 createApp 接入人事、财务、库存、采购、销售和工单。打开出差示例，助手会查假期、预算和库存，等仓管批准后再预留物资。示例无需模型密钥。', 'Connect HR, finance, inventory, procurement, sales and support with createApp. In the travel demo, the agent checks leave, budget and stock before requesting approval to reserve supplies. No model key required.')}</p>
      <div class="buttons"><a class="btn primary" href="${home}docs/business/">${t('接入业务系统', 'Integration guide')} ${icon('arrow')}</a>
        <a class="btn" href="${base}downloads/dsh-office.zip">${icon('download')} ${t('下载办公示例', 'Office demo')} ZIP</a></div>
      <nav class="jump" aria-label="${t('应用开发指南', 'Application guides')}">
        ${guide('docs/replenishment/', '智能补货（main 预览）', 'Stock replenishment (main)')}
        ${guide('docs/refund/', '订单退款示例', 'Refund example')}
        ${guide('docs/app-presets/', '应用预设', 'App presets')}
        ${guide('docs/openapi-tools/', 'OpenAPI 生成界面', 'UI from OpenAPI')}
        ${guide('docs/chat-ui/', '动态表单与会话恢复', 'Forms and chat recovery')}
        ${guide('docs/task-client/#followapproval', '跟踪审批结果', 'Follow approvals')}
      </nav>
    </div>
    <div class="downloads">
      <h2>${t('已有网关？只装轻量客户端', 'Have a gateway? Install just the client')}</h2>
      <p>${t('客户端运行时依赖为零。从 v0.6.0 起，配合同版本网关，React 和 Vue 组件可恢复待填表单、审批进度和回执。', 'The client has no runtime dependencies. Starting with v0.6.0, pair it with a matching gateway to restore forms, approvals and receipts in React and Vue.')}</p>
      <div class="snippet"><div><span>${browser.source} · v${npm.clientVersion}</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code>${browser.install}</code></pre></div>
      <nav class="jump">${guide('docs/light-client/', '轻量客户端指南', 'Browser client guide')}<a href="${browser.url}">${browser.source} ${icon('open')}</a></nav>
    </div>
  </section>` : ''}
  ${architectureShowcase(c)}
  ${enterpriseInstall(c)}
  <section class="wrap compact sdk-section" id="plugins" aria-labelledby="plugins-title">
    <div class="sdk-heading">
      <div>
        <h2 id="plugins-title">${t('复用现成的 DSH 插件', 'Reuse existing DSH plugins')}</h2>
        <p>${t('从 npm 或 GitHub 选择兼容的插件，生成带调用示例的项目，无需手写适配器。', 'Generate a starter from a compatible npm package or GitHub repository. The SDK discovers the tools for you.')}</p>
      </div>
      <a class="more" href="${base}preview/plugins/">${t('浏览插件市场', 'Browse directory')} ${icon('open')}</a>
    </div>
    ${pluginFinder(c)}
    <nav class="jump" aria-label="${t('插件开发', 'Plugin development')}">
      ${guide('docs/community/', '接入 npm 和 GitHub 包', 'Use npm and GitHub packages')}
      ${guide('preview/compatibility/', '检查插件兼容性', 'Check compatibility')}
      ${guide('docs/extensions/', '安装、升级与锁定插件', 'Install, upgrade and pin plugins')}
      ${guide('docs/connector-market/', '企业连接器市场', 'Enterprise connector market')}
      ${guide('docs/plugin-development/', '开发自己的插件', 'Build a plugin')}
    </nav>
  </section>
  <section class="sdk-workflow" aria-labelledby="workflow-title">
    <div class="wrap compact sdk-split sdk-section">
      <div>
        <h2 id="workflow-title">${t('用一笔订单试跑售后助手', 'Try a support workflow')}</h2>
        <p>${t('助手同时查退货政策和订单签收日期，算出剩余天数。这个示例在浏览器里使用合成数据，无需模型密钥。', 'The assistant checks a return policy and a delivery date in parallel, then calculates the days remaining. This browser demo uses synthetic data and needs no API key.')}</p>
        <div class="sdk-guides">
          ${guide('preview/#trial', '切换订单状态，查看执行记录', 'Try access denial and inspect the trace')}
          ${guide('docs/library/', '设置企业知识库与读者权限', 'Configure library access')}
          ${guide('docs/library-import/', '导入 PDF、Word、Excel 并核对变更', 'Import PDF, Word and Excel files and review changes')}
          ${guide('docs/vectors/', '比较向量检索、混合检索与重排序', 'Compare vector search, hybrid search and reranking')}
          ${guide('docs/rag/', '接入 Dify 或 RAGFlow 知识库', 'Connect Dify or RAGFlow')}
          ${guide('docs/connectors/', '读取自己的业务数据', 'Read from your business APIs')}
        </div>
      </div>
      ${demo(t)}
    </div>
  </section>
  <section class="wrap compact sdk-section" id="automation" aria-labelledby="automation-title">
    <div class="sdk-heading">
      <h2 id="automation-title">${t('编排应用，跟踪每次运行', 'Build apps and track each run')}</h2>
      <a class="more" href="${home}docs/">${t('浏览开发文档', 'Browse the guides')} ${icon('arrow')}</a>
    </div>
    <div class="sdk-start">
      <div>
        <h3>${t('编排并发布流程', 'Design and publish a workflow')}</h3>
        <p>${t('将工单信息传给下游节点，让异常路径进入人工复核。先向少量员工发布，确认结果后再扩大范围。', 'Map ticket details to later steps and route exceptions for review. Start with a small group before expanding access.')}</p>
        <nav class="sdk-guides">
          ${guide('docs/studio/', '在自由画布编排分支与并行路径', 'Build conditional and parallel paths')}
          ${guide('docs/flow-controls/', '设置输入映射、条件和异常处理', 'Map inputs, define conditions and handle errors')}
          ${guide('preview/workflow/', '在线体验工作流导出', 'Try the workflow exporter')}
          ${guide('docs/exchange/', '在私有市场分发应用模板', 'Share templates in a private market')}
          ${guide('docs/publishing/', '灰度发布员工应用与版本回滚', 'Roll out and roll back employee apps')}
          ${guide('docs/runs/', '回放多 Agent 协作与失败节点', 'Trace agent teams and inspect failures')}
        </nav>
      </div>
      <div>
        <h3>${t('触发应用并跟踪进度', 'Trigger apps and track progress')}</h3>
        <p>${t('定时生成日报，或让工单系统用签名请求触发应用。查看队列和运行指标，核对失败原因后处理任务。', 'Schedule a daily report or trigger an app with a signed ticket event. Review the queue and run metrics to investigate failures.')}</p>
        <nav class="sdk-guides">
          ${guide('docs/schedules/', '创建定时任务并指定执行成员', 'Schedule a run as a member')}
          ${guide('docs/webhooks/', '验证入站 Webhook 并投递运行通知', 'Verify webhooks and send run events')}
          ${guide('docs/queue/', '提交队列任务并核查死信', 'Enqueue jobs and investigate dead letters')}
          ${guide('docs/recovery/', '查看工作流断点并恢复执行', 'Inspect checkpoints and resume a run')}
          ${guide('docs/operations/', '在可观测性中心查看运行指标', 'Monitor runs in the operations dashboard')}
        </nav>
      </div>
    </div>
    <nav class="jump" aria-label="${t('企业接入与治理', 'Enterprise setup and governance')}">
      ${guide('docs/onboarding/', '企业开户与成员目录', 'Tenants and members')}
      ${guide('docs/sso/', '企业单点登录', 'Enterprise SSO')}
      ${guide('docs/api-keys/', '应用 API Key', 'Application API keys')}
      ${guide('docs/model-gateway/', '企业模型网关', 'Model gateway')}
      ${guide('docs/model-center/', '模型路由与成本', 'Model routing and costs')}
    </nav>
  </section>
  <section class="wrap compact sdk-section" id="console">
    <div class="downloads sdk-install">${sdkInstall(c)}</div>
    <div class="sdk-start">
      <div>
        <h3>${t('开发第一个 Agent', 'Build your first agent')}</h3>
        <p>${t('TypeScript、Go 和 Python 均支持进程内直调，也可通过 HTTP/SSE 接入同一个零信任多租户网关。', 'Run in-process from TypeScript, Go or Python—or connect all three to the shared zero-trust HTTP/SSE gateway.')}</p>
        <nav class="jump">
          ${guide('docs/quickstart/', '快速开始', 'Quickstart')}
          ${guide('docs/composed-app/', '组合应用示例', 'Compose an app')}
          ${guide('docs/dev-tools/', '本地调试器', 'Local debugger')}
          ${guide('docs/chat-ui/', 'React 与 Vue 组件', 'React and Vue chat')}
          ${guide('docs/app-worker/', '长任务自动恢复', 'Recover background tasks')}
          ${guide('preview/templates/', '下载应用模板', 'Application templates')}
          ${guide('preview/#downloads', '其他语言安装包', 'Client downloads')}
        </nav>
      </div>
      <div>
        <h3>${t('接入企业环境', 'Connect your business systems')}</h3>
        <p>${t('模板中心固定使用历史预览版归档。部署前请核对生成项目的依赖版本。', 'Templates use a pinned preview archive. Check the generated project dependencies before deployment.')}</p>
        <nav class="jump">
          ${guide('docs/enterprise-guide/', '接入指南', 'Integration guide')}
          ${guide('preview/pilots/', '行业试点', 'Industry pilots')}
          ${guide('preview/quality/', '评测知识库', 'Evaluate retrieval')}
          ${guide('preview/deploy/', '私有化部署', 'Private deployment')}
          ${guide('docs/production/', '生产检查', 'Production checks')}
          ${guide('preview/acceptance/', '查看验收报告', 'Check reports')}
        </nav>
      </div>
    </div>
  </section>
  </main>`
}

export function preview(c) {
  const { t, base, home, version, release, receipts, esc, github, download, npm, highlight } = c
  const suffix = version.slice(1)
  const whlName = 'dsh_app_sdk-' + suffix.replace('-dev.', '.dev') + '-py3-none-any.whl'
  const browser = browserDistribution(c)
  const core = coreDistribution(c)
  const liveTagUrl = github + '/releases/tag/v' + npm.version

  const presets = [
    {
      id: 'standard',
      pill: 'PASS',
      kind: 'pass',
      title: t('A41 正常可退', 'A41 Eligible'),
      desc: t('lin · 签收 3 天 / 7 天政策 → 剩余 4 天', 'lin · 3d delivered / 7d window → 4d left'),
    },
    {
      id: 'expired',
      pill: 'RULE',
      kind: 'rule',
      title: t('B12 超期拒退', 'B12 Window Closed'),
      desc: t('lin · 签收 9 天 / 7 天政策 → 业务规则拦截', 'lin · 9d delivered / 7d window → rule closed'),
    },
    {
      id: 'retry',
      pill: 'RETRY',
      kind: 'retry',
      title: t('繁忙自动重试', 'Transient Retry'),
      desc: t('policy 遇 TENANT_BUSY → 仅重试幂等只读 2×', 'policy hits TENANT_BUSY → idempotent read retries 2×'),
    },
    {
      id: 'denied',
      pill: 'DENIED',
      kind: 'denied',
      title: t('越权访问拦截', 'Access Denied'),
      desc: t('other 查 A41 → delivery 拒退并取消并发分支', 'other queries A41 → DENIED cancels sibling & skips draft'),
    },
  ]

  const initialTs = `import { dag, textKnowledge } from '@yuhangwu97/dsh-app-sdk'

const principal = { tenant: 'shop', user: 'lin' }
const flow = dag({ concurrency: 2 })
  .node('policy', [], async ({ principal, signal }) => {
    const [p] = await knowledge.search('returns', principal, 1)
    if (p?.revision !== '1') throw new AppError('INSUFFICIENT_EVIDENCE')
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
    ['ts', 'TypeScript', 'typescript', 'Node.js 24.9+ · In-Process & Gateway', initialTs],
    ['go', 'Go', 'go', 'Go 1.22+ · In-Process & Gateway', initialGo],
    ['py', 'Python', 'python', 'Python 3.10+ · In-Process & Gateway', initialPy],
  ]

  const coreLabs = [
    [
      'workflow',
      'workflow',
      'DAG → 3 Langs',
      '可视化工作流编排',
      'Visual Workflow Builder',
      '在画布上连接并行节点与重试策略，实时试跑并一键导出 TypeScript、Go 或 Python 项目。',
      'Connect parallel nodes and retry policies, dry-run in-browser, and export runnable Node.js, Go or Python projects.',
    ],
    [
      'source',
      'connect',
      'Plugin Starters',
      '多语言插件示例生成器',
      'Multi-Language Plugin Starters',
      '选择兼容的 npm / GitHub DSH 插件与目标语言，自动生成带兼容性校验脚本的可运行脚手架。',
      'Pick a compatible npm or GitHub DSH plugin and download a Node.js, Go or Python starter with automated checks.',
    ],
    [
      'book',
      'quality',
      'ACL & Freshness',
      '知识检索验收实验室',
      'Knowledge Retrieval Lab',
      '导入评测集，切换读者身份、租户和生效日期，定位漏检、过期政策版本与越权召回风险。',
      'Import evaluation fixtures, switch principals and dates, and catch stale policy revisions or cross-tenant leaks.',
    ],
    [
      'boxes',
      'templates',
      '3 Enterprise Apps',
      '企业应用模板中心',
      'Enterprise App Templates',
      '直接改写知识助手、智能客服或审批助手的业务规则与数据，下载完整可运行的项目包。',
      'Customize sample records and policies for knowledge, customer service or approval assistants and export a ready project.',
    ],
  ]

  const opsLabs = [
    [
      'plug',
      'plugins',
      'Directory',
      '插件市场目录',
      'Plugin Directory',
      '按来源、关键词和分类检索已验证的社区插件目录快照。',
      'Browse and filter the archived community plugin directory by source, keyword or category.',
      true,
    ],
    [
      'shield',
      'compatibility',
      'Batch Verify',
      '插件兼容性认证',
      'Plugin Compatibility',
      '批量核验插件安装、工具发现与真实调用，筛查失败报告。',
      'Batch-check plugin installs, tool discovery and calls, and filter failures in local reports.',
      false,
    ],
    [
      'check',
      'acceptance',
      'Release Gate',
      '企业验收中心',
      'Enterprise Acceptance',
      '载入本地验收报告，区分合成校验项与上线前目标环境必验项。',
      'Inspect local verification reports and separate synthetic checks from target-environment gates.',
      false,
    ],
    [
      'order',
      'pilots',
      '9 Verticals',
      '行业试点与连接器',
      'Industry Pilots & Connectors',
      '从九个行业场景起步，用飞书、Gitea、OpenAPI 或 PostgreSQL 替换合成数据。',
      'Start from nine industry pilots and swap synthetic fixtures with Feishu, Gitea, OpenAPI or PostgreSQL.',
      false,
    ],
    [
      'layers',
      'deploy',
      'Docker Compose',
      '企业私有化部署',
      'Private Deployment',
      '下载 Docker Compose 私有部署包，验收双租户隔离、授权与持久化。',
      'Download the Docker Compose deployment kit and verify dual-tenant isolation, grants and persistence.',
      false,
    ],
    [
      'activity',
      'knowledge',
      'ZH Workbench',
      '知识库验收台',
      'Knowledge Check',
      '切换客户与内部员工身份，直观核对召回命中、漏检与越权边界。',
      'Switch customer and staff identities to audit recall, misses and access boundaries (Chinese UI).',
      true,
    ],
  ]

  const wire = `<svg class="pg-wire" viewBox="0 0 400 28" preserveAspectRatio="none" aria-hidden="true"><path d="M200 0V6Q200 14 190 14H110Q100 14 100 22V28M200 6Q200 14 210 14H290Q300 14 300 22V28"/><circle cx="200" cy="6" r="2.8"/></svg>`
  const wireFlip = `<svg class="pg-wire flip" viewBox="0 0 400 28" preserveAspectRatio="none" aria-hidden="true"><path d="M200 0V6Q200 14 190 14H110Q100 14 100 22V28M200 6Q200 14 210 14H290Q300 14 300 22V28"/><circle cx="200" cy="6" r="2.8"/></svg>`

  const langInstallTabs = [
    {
      id: 'ts',
      label: 'TypeScript',
      runtime: 'Node.js 24.9+ · ' + core.source,
      desc: t(
        '核心 SDK 支持按子路径导入。通过 createApp 统一接入业务工具、会话和后台任务。',
        'Import the modules you need. Use createApp to connect business tools, conversations and background tasks.',
      ),
      cmd: `${core.install}\nnpx --no-install dsh-app console --demo`,
      links: [
        [home + 'docs/quickstart/', t('快速开始指南', 'Quickstart guide'), 'arrow'],
        [liveTagUrl, 'GitHub v' + npm.version, 'open'],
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
        '从发行标签安装 Python 客户端，支持进程内直调和同步、异步 HTTP/SSE。下方历史预览版 Wheel 不含组合应用接口。',
        'Install from the release tag for in-process execution and sync or async HTTP/SSE. The archived preview wheel below predates the composed client.',
      ),
      cmd: `python3 -m pip install "dsh-app-sdk @ git+${github}.git@v${npm.version}#subdirectory=clients/python"`,
      links: [
        [github + '/tree/v' + npm.version + '/clients/python', 'GitHub v' + npm.version, 'open'],
        [home + 'docs/python/', t('Python 接入文档', 'Python guide'), 'arrow'],
      ],
    },
  ]

  return `<main class="wrap preview-page" id="main">
  <section class="pg-hero" aria-labelledby="pg-hero-title">
    <div class="pg-hero-copy">
      <div class="pg-badges">
        <a class="pg-badge pg-badge-live" href="${liveTagUrl}"><i></i><span>@yuhangwu97/dsh-app-sdk@${npm.version} · ${npm.published ? 'npm LIVE' : 'GitHub Release'}</span>${icon('open')}</a>
        <a class="pg-badge" href="${release}"><span>${t('预览资产', 'Preview assets')} ${version}</span>${icon('open')}</a>
        <span class="pg-badge">${icon('shield')}<span>${t('零 API Key · 浏览器真实执行', '0 API Keys · Real Browser DAG')}</span></span>
      </div>
      <h1 id="pg-hero-title">${t('SDK 交互式演练场', 'Interactive SDK Playground')}</h1>
      <p>${t('在浏览器里真实执行 SDK 的 dag() 并发编排、知识版本检索与越权中断机制，同步预览三语言代码与安全边界核验。', 'Execute the real dag() engine, revision-checked knowledge retrieval, and mid-flight access denial right in your browser—with synced 3-language code and live security boundary receipts.')}</p>
    </div>
    <nav class="pg-jump" aria-label="${t('演练场快捷跳转', 'Playground quick links')}">
      <a href="#labs">${icon('boxes')}${t('开发实验室', 'Labs Hub')}</a>
      <a href="#receipts">${icon('plug')}${t('插件回执', 'Plugin Receipts')}</a>
      <a href="#downloads">${icon('download')}${t('三语言安装', '3-Lang Install')}</a>
      <a href="${home}docs/enterprise-guide/">${icon('shield')}${t('企业接入与验收', 'Enterprise Guide')}</a>
    </nav>
  </section>

  <section class="pg-shell" id="trial" aria-label="${t('交互式 SDK 演练场', 'Interactive SDK Playground')}">
    <div class="pg-topbar">
      <div class="pg-topbar-left">
        <div class="window-dots" aria-hidden="true"><i></i><i></i><i></i></div>
        <span class="pg-title-chip">${icon('workflow')} <span>${t('售后退货工作流 · Live Runtime', 'Support Return Workflow · Live Runtime')}</span></span>
        <span class="pg-live-pill"><i></i><span>LIVE · REAL dag()</span></span>
      </div>
      <div class="pg-topbar-right">
        <span id="pg-status" class="pg-status-readout pg-nums" role="status">${t('就绪 · 合成订单', 'Ready · synthetic orders')}</span>
        <button type="button" id="pg-reset" class="pg-btn-ghost">${icon('refresh')}<span>${t('重置', 'Reset')}</span></button>
        <button type="button" id="pg-run" class="pg-btn-run">${icon('play')}<span>${t('运行工作流', 'Run Workflow')}</span></button>
      </div>
    </div>

    <div class="pg-split">
      <div class="pg-pane-left">
        <div>
          <div class="pg-block-head">
            <span class="pg-block-label">${t('01 / 选择预设场景', '01 / Scenario Presets')}</span>
            <span class="pg-block-hint">${t('点击即刻在浏览器执行', 'Click to execute live')}</span>
          </div>
          <div class="pg-presets" role="group" aria-label="${t('预设场景', 'Scenario presets')}">
            ${presets
              .map(
                (p, i) => `<button type="button" class="pg-preset" data-pg-scenario="${p.id}" aria-pressed="${i === 0}">
                  <span class="pg-preset-top"><strong>${p.title}</strong><span class="pg-pill" data-kind="${p.kind}">${p.pill}</span></span>
                  <small>${p.desc}</small>
                </button>`,
              )
              .join('')}
          </div>
        </div>

        <div>
          <div class="pg-block-head">
            <span class="pg-block-label">${t('02 / 交互式上下文控制', '02 / Context & Fault Controls')}</span>
            <span class="pg-block-hint">${t('实时联动代码与执行图', 'Syncs live with code & DAG')}</span>
          </div>
          <div class="pg-controls">
            <div class="pg-control-group">
              <label>${t('调用身份 Principal', 'Principal')}</label>
              <div class="pg-seg" role="group" aria-label="${t('选择身份', 'Select principal')}">
                <button type="button" data-pg-user="lin" aria-pressed="true">lin</button>
                <button type="button" data-pg-user="other" aria-pressed="false">other</button>
                <button type="button" data-pg-user="invalid" aria-pressed="false">${t('无效', 'empty')}</button>
              </div>
            </div>
            <div class="pg-control-group">
              <label>${t('订单对象 Order', 'Order')}</label>
              <div class="pg-seg" role="group" aria-label="${t('选择订单', 'Select order')}">
                <button type="button" data-pg-order="A41" aria-pressed="true">A41 · 3d</button>
                <button type="button" data-pg-order="B12" aria-pressed="false">B12 · 9d</button>
              </div>
            </div>
            <div class="pg-control-group">
              <label>${t('故障注入 Fault', 'Fault')}</label>
              <div class="pg-seg" role="group" aria-label="${t('选择故障模式', 'Select fault mode')}">
                <button type="button" data-pg-fault="none" aria-pressed="true">${t('正常', 'None')}</button>
                <button type="button" data-pg-fault="busy" aria-pressed="false">BUSY 2×</button>
              </div>
            </div>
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
                <span class="pg-node-title">${icon('book')}<span>policy · ${t('政策检索', 'Policy')}</span></span>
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
                <span class="pg-node-title">${icon('order')}<span>delivery · ${t('订单查询', 'Order')}</span></span>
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
              <span class="pg-node-title">${icon('workflow')}<span>draft · ${t('规则计算与回复', 'Rule Calc & Draft')}</span></span>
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
            <button type="button" role="tab" id="pg-out-tab-result" aria-controls="pg-out-panel-result" aria-selected="true" tabindex="0">${icon('check')}<span>${t('结果与引用', 'Result & Citations')}</span></button>
            <button type="button" role="tab" id="pg-out-tab-trace" aria-controls="pg-out-panel-trace" aria-selected="false" tabindex="-1">${icon('activity')}<span>${t('回执与 Trace', 'Trace & Receipts')}</span></button>
            <button type="button" role="tab" id="pg-out-tab-security" aria-controls="pg-out-panel-security" aria-selected="false" tabindex="-1">${icon('shield')}<span>${t('安全边界核验', 'Security Boundaries')}</span></button>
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
              <span>${t('浏览器真实运行 src/orchestration/dag.ts 与内存知识适配器', 'Powered by src/orchestration/dag.ts + textKnowledge()')}</span>
              <a href="${home}articles/workflows/">${t('理解并行、重试与恢复', 'Retries & cancellation deep dive')} ${icon('arrow')}</a>
            </div>
          </section>

          <section class="pg-inspector-panel" role="tabpanel" id="pg-out-panel-trace" aria-labelledby="pg-out-tab-trace" hidden>
            <div class="pg-trace-wrap">
              <table class="pg-trace-table">
                <thead>
                  <tr>${t(['节点', '状态', '尝试次数', '耗时'], ['Step', 'Status', 'Attempts', 'Duration']).map((h) => `<th>${h}</th>`).join('')}</tr>
                </thead>
                <tbody id="pg-trace-body"></tbody>
              </table>
            </div>
            <div class="snippet pg-receipt-json">
              <div><span>Structured Receipt · JSON</span><button type="button" class="copy" aria-live="polite">${icon('copy')}${t('复制', 'Copy')}</button></div>
              <pre tabindex="0"><code id="pg-receipt-code">{}</code></pre>
            </div>
          </section>

          <section class="pg-inspector-panel" role="tabpanel" id="pg-out-panel-security" aria-labelledby="pg-out-tab-security" hidden>
            <div id="pg-sec-list" class="pg-sec-list"></div>
            <div class="pg-panel-foot">
              <span>${t('每步执行均遵循零信任宿主隔离与 Zod 严格校验契约', 'Every step enforces zero-trust host isolation and strict Zod schemas')}</span>
              <a href="${home}docs/isolation-check/">${t('查看隔离测试报告', 'Isolation verification')} ${icon('arrow')}</a>
            </div>
          </section>
        </div>
      </div>
    </div>
  </section>

  <section class="pg-section" id="labs" aria-labelledby="pg-labs-title">
    <div class="pg-sec-head">
      <div>
        <span class="eyebrow">INTERACTIVE LABS HUB</span>
        <h2 id="pg-labs-title">${t('交互式开发实验室与企业工具箱', 'Interactive Developer Labs & Enterprise Suite')}</h2>
        <p>${t('全部在浏览器本地运行：从 DAG 可视化导出与三语言脚手架，到知识库权限验收与私有化 Docker 部署包。', 'Every tool runs locally in your browser—from visual DAG builders and 3-language starters to retrieval ACL labs and private Docker deployment kits.')}</p>
      </div>
      <a class="more" href="${home}docs/enterprise-guide/">${t('企业接入与验收指南', 'Enterprise integration guide')} ${icon('arrow')}</a>
    </div>

    <div class="pg-tier-label">${t('TIER 1 · 核心开发实验室', 'TIER 1 · Core Developer Labs')}</div>
    <div class="pg-tier-core">
      ${coreLabs
        .map(
          ([img, key, badge, zh, en, cz, ce]) => `<a class="pg-lab-card" href="${home}preview/${key}/">
            <div class="pg-lab-top">
              <span class="icon-well">${icon(img)}</span>
              <span class="pg-lab-tag">${badge}</span>
            </div>
            <h3><span>${t(zh, en)}</span>${icon('arrow')}</h3>
            <p>${t(cz, ce)}</p>
          </a>`,
        )
        .join('')}
    </div>

    <div class="pg-tier-label">${t('TIER 2 · 企业运维与生态工具', 'TIER 2 · Enterprise & Ecosystem Tools')}</div>
    <div class="pg-tier-ops">
      ${opsLabs
        .map(
          ([img, key, badge, zh, en, cz, ce, useBase]) => `<a class="pg-lab-card pg-lab-compact" href="${useBase ? base : home}preview/${key}/">
            <div class="pg-lab-top">
              <span class="icon-well sm">${icon(img)}</span>
              <span class="pg-lab-tag">${badge}</span>
            </div>
            <h3><span>${t(zh, en)}</span>${icon('arrow')}</h3>
            <p>${t(cz, ce)}</p>
          </a>`,
        )
        .join('')}
    </div>
  </section>

  <section class="pg-section" id="receipts" aria-labelledby="pg-receipts-title">
    <div class="pg-sec-head">
      <div>
        <span class="eyebrow">VERIFIED PLUGIN TELEMETRY</span>
        <h2 id="pg-receipts-title">${t('社区插件历史实测回执', 'Verified Community Plugin Receipts')}</h2>
        <p>${t('展开任意卡片即可核对固定来源选择器、实测输入参数、原始返回值，并一键跳转到多语言脚手架生成器。', 'Expand any telemetry card to inspect the pinned selector, exact arguments, and captured output—or jump directly into a runnable starter project.')}</p>
      </div>
      <a class="more" href="${base}assets/community-checks.json">${t('原始 JSON 数据', 'Raw JSON')} ${icon('open')}</a>
    </div>

    <div class="pg-receipt-meta-bar">
      <span class="pg-badge pg-badge-live"><i></i><span>${c.communityDate} · ${receipts.calls.length} ${t('次验证调用', 'verified calls')}</span></span>
      <span><a href="${base}preview/plugins/offline.html">${t('离线插件目录快照', 'Offline plugin directory snapshot')}</a> · <a href="${home}preview/compatibility/#release">SDK ${version} ${t('兼容性报告', 'compatibility report')}</a></span>
    </div>

    <div class="pg-receipts-grid">
      ${receipts.calls
        .map(
          (call) => `<details class="pg-receipt">
            <summary>
              <span class="pg-receipt-chev" aria-hidden="true">${icon('down')}</span>
              <code class="pg-receipt-tool">${esc(call.tool)}</code>
              <span class="pg-receipt-pkg">${esc(call.selector.split('#')[0])}</span>
              <span class="pg-receipt-verified">${icon('check')} VERIFIED</span>
            </summary>
            <div class="pg-receipt-body">
              <div class="pg-receipt-kv">
                <div class="pg-receipt-cell">
                  <small>${t('固定选择器 Pinned Selector', 'Pinned Selector')}</small>
                  <pre>${esc(call.selector)}</pre>
                </div>
                <div class="pg-receipt-cell">
                  <small>${t('调用参数 Arguments', 'Arguments')}</small>
                  <pre>${esc(JSON.stringify(call.args, null, 2))}</pre>
                </div>
                <div class="pg-receipt-cell full">
                  <small>${t('原始返回 Captured Output', 'Captured Output')}</small>
                  <pre>${esc(call.text)}</pre>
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
    <p style="margin-top: 16px;"><a class="more" href="${home}articles/plugins/">${t('复现一次真实插件调用', 'Reproduce a real plugin call')} ${icon('arrow')}</a></p>
  </section>

  <section class="pg-section" id="downloads" aria-labelledby="pg-downloads-title">
    <div class="pg-sec-head">
      <div>
        <span class="eyebrow">INSTALL &amp; VERIFIED RELEASES</span>
        <h2 id="pg-downloads-title">${t('三语言 SDK 安装与校验归档', '3-Language SDK Install & Verified Archives')}</h2>
        <p>${t(`Node.js 从 ${core.source} 安装 v${npm.version}，Go 使用子模块标签 v${goVersion}，Python 从 GitHub 源码安装。三种语言均可接入多租户网关。`, `Install Node.js SDK v${npm.version} from ${core.source}, Go from module tag v${goVersion} and Python from GitHub source. All three support the multi-tenant gateway.`)}</p>
      </div>
      <a class="more" href="${home}docs/distribution/">${t('各语言安装与校验说明', 'Full installation guide')} ${icon('arrow')}</a>
    </div>

    <div class="pg-downloads-grid">
      <div class="downloads install-card pg-install-panel">${sdkInstall(c)}</div>

      <div class="pg-lang-install" data-tabs>
        <div class="pg-lang-head">
          <h3>${t('按语言快速安装', 'Quick Install by Runtime')}</h3>
          <span class="pg-lab-tag">TS · Go · Python</span>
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
        <h3>GitHub Releases · ${version} (${t('固定预览资产与离线归档', 'Pinned Preview Archives & Checksums')})</h3>
        <a class="more" href="${liveTagUrl}">${t('查看 v' + npm.version + ' 正式发行版', 'View v' + npm.version + ' Release')} ${icon('open')}</a>
      </div>
      <p>${t('在线生成项目与 Python 离线安装包当前固定在', 'Browser-generated projects and offline Python archives are pinned to')} <code>${version}</code>${t('。官方 DeepSeek 端点与生产级多租户隔离部署前仍需完成实测：', '. Complete target-environment verification before production rollout:')} <a href="${home}docs/production/">${t('六项生产验收', 'Production checks')}</a></p>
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
