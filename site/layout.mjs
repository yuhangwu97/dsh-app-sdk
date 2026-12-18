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
    <div class="footer-meta"><span>${t('独立社区项目', 'Independent community project')}</span><span>·</span><a href="${github}/blob/main/LICENSE">MIT License</a><span>·</span><a href="${release}">${t('GitHub 固定版', 'Pinned release')} ${version}</a></div>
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
    <a href="${release}">${t('发行版本', 'Releases')} (${version})</a>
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

const archiveName = (version) => 'yuhangwu97-dsh-app-sdk-' + version + '.tgz'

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
      id: 'arch-security',
      iconName: 'shield',
      tab: t('零信任安全边界与多语言网关', 'Zero-Trust Boundary & Multi-Language Gateway'),
      file: 'security-boundary.svg',
      width: 1200,
      height: 560,
      alt: t(
        'DSH App SDK 零信任宿主安全边界、隔离子进程运行时与四语言多租户网关架构图',
        'DSH App SDK zero-trust host security boundary, isolated child runtime, and multi-language gateway diagram',
      ),
      meta: t(
        '子进程 0 密钥 · 禁用内置 Shell/FS · 每步 TOCTOU 重验 · PostgreSQL FORCE RLS',
        '0 keys in child · Built-in shell/FS disabled · Mid-flight TOCTOU · PostgreSQL FORCE RLS',
      ),
    },
    {
      id: 'arch-layers',
      iconName: 'layers',
      tab: t('5 层严格单向架构（0 循环依赖）', 'Strict 5-Layer Architecture (0 Cycles)'),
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
          <span class="arch-kicker">ARCHITECTURE · ZERO-TRUST &amp; 5-LAYER CI GATE</span>
          <h2 id="arch-title">${t('零信任安全边界与 5 层严格单向架构', 'Zero-trust boundary & 5-layer architecture')}</h2>
          <p>${t('模型密钥、数据库凭据与 TOCTOU 授权校验始终留在受信任宿主进程；119 个源码模块按 5 层单向依赖切分，CI 强校验 0 循环依赖。', 'Model keys, database credentials, and mid-flight TOCTOU checks stay strictly inside the trusted host; 119 source modules follow a CI-enforced 5-layer graph with zero cycles.')}</p>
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

function enterpriseInstall({ t, base, home, sourceVersion, github }) {
  const file = archiveName(sourceVersion.slice(1))
  const downloads = base + 'downloads/'
  const commands = `npm init -y
npm install --ignore-scripts https://yuhangwu97.github.io${downloads}${file}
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
      <p><strong>${sourceVersion} · main</strong> · ${t('官网滚动构建，内容可能更新。请留存安装包和校验值。', 'Rolling snapshot. Save the archive and checksum for reproducibility.')}</p>
      <nav><a class="btn" href="${downloads + file}">${icon('download')}${t('下载 SDK', 'Get SDK')} · TGZ</a>
      <a class="btn" href="${downloads}SHA256SUMS">SHA-256</a><a class="btn" href="${downloads}SOURCE_COMMIT">Commit</a></nav>
      <div class="snippet"><div><span>Node.js 24.9+ · Bash</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code>${commands}</code></pre></div>
      <p>${t('在空目录运行。提示时输入随机生成的 64 位十六进制令牌。打开终端显示的地址，用同一令牌连接后搜索“报销”。', 'Run in an empty directory. Enter a random 64-character hex token when prompted. Open the printed URL, connect with the same token and search for “expenses”.')}</p>
      <nav class="jump"><a href="${home}docs/studio-deploy/">${t('Docker 部署', 'Docker setup')} ${icon('arrow')}</a><a href="${home}docs/quickstart/">${t('接入指南', 'Quickstart')} ${icon('arrow')}</a><a href="${github}/tree/main/apps/enterprise-web">${t('前端源码', 'UI source')} ${icon('open')}</a><a href="#console">${t('固定版控制台', 'Pinned console')} ${icon('down')}</a></nav>
    </div>
  </section>`
}

export function landing(c) {
  const { t, home, base, version, release } = c
  const guide = (path, zh, en) => `<a href="${home + path}">${t(zh, en)} ${icon('arrow')}</a>`
  return `<main id="main" class="sdk-home">
  <section class="sdk-intro" aria-labelledby="home-title">
    <div class="wrap compact sdk-split">
      <div class="sdk-copy">
        <a class="sdk-release" href="${release}">${icon('boxes')} ${version} · ${t('开源预览版', 'Open-source preview')} ${icon('next')}</a>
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
        <p>${t('用 TypeScript 直接嵌入 SDK。Go、Python 和 Java 服务通过 HTTP 接入 Node.js 网关。', 'Embed the SDK in TypeScript or connect Go, Python and Java services to the Node.js gateway over HTTP.')}</p>
        <nav class="jump">
          ${guide('docs/quickstart/', '快速开始', 'Quickstart')}
          ${guide('preview/templates/', '下载应用模板', 'Application templates')}
          ${guide('preview/#downloads', '其他语言安装包', 'Client downloads')}
        </nav>
      </div>
      <div>
        <h3>${t('接入企业环境', 'Connect your business systems')}</h3>
        <p>${t('模板中心固定使用 GitHub 预览版。企业工作台与文档跟随 main 更新，部署前请核对版本。', 'Templates use the pinned GitHub preview. The workbench and docs follow main. Check your version and deployment environment before rollout.')}</p>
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
  const { t, base, home, version, release, receipts, esc, github, download } = c
  const assets = ['standard', 'expired', 'retry', 'denied']
  const cases = t(
    ['正常退货', '超过期限', '临时繁忙', '无权访问'],
    ['Eligible', 'Expired', 'Retry', 'No access'],
  )
  const options = [
    [
      'check',
      'acceptance',
      '企业验收中心',
      'Enterprise checks',
      '打开本地报告，筛选失败项与上线前的待验项。',
      'Open a local report and filter failures or missing target checks.',
    ],
    [
      'order',
      'pilots',
      '行业试点与连接器',
      'Industry pilots and connectors',
      '从九个行业示例中选一个，用自己的业务数据源替换合成记录。',
      'Start with one of nine scenarios and connect your records.',
    ],
    [
      'book',
      'quality',
      '知识验收实验室',
      'Knowledge test lab',
      '导入测试集，切换身份和日期，找出越权或过期的结果。',
      'Import fixtures, switch readers and dates, and catch unauthorized results.',
    ],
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
      'boxes',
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
      'shield',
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
  <div class="intro"><a class="tag" href="${release}"><i></i><span>GitHub ${version}</span>${icon('open')}</a>
  <h1>${t('开发预览', 'Developer preview')}</h1>
  <p>${t('在浏览器里编排工作流、选用社区插件，或从一个可运行的业务模板开始。无需账号和模型密钥。', 'Build a workflow, explore plugins or start from a runnable application. No account or model key required.')}</p>
  <nav class="jump"><a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise pilot guide')} ${icon('arrow')}</a><a href="${home}preview/deploy/">${t('企业私有化部署', 'Private deployment')} ${icon('arrow')}</a><a href="#trial">${t('试跑售后流程', 'Try a workflow')} ${icon('down')}</a><a href="#downloads">${t('下载 SDK', 'Download SDK')} ${icon('download')}</a></nav></div>
  <section class="labs">${options.map(([image, key, zh, en, cz, ce]) => `<a href="${['plugins', 'knowledge'].includes(key) ? base : home}preview/${key}/"><span class="icon-well sm">${icon(image)}</span><h2>${t(zh, en)} ${icon('arrow')}</h2><p>${t(cz, ce)}</p></a>`).join('')}</section>
  <div class="tryout" id="trial"><div><h2>${t('试跑售后工作流', 'Run a support workflow')}</h2>
  <p>${t('浏览器实际执行 SDK 的 dag() 和文本检索。使用合成订单和固定规则，不连接模型、生产接口或第三方插件。', 'The SDK’s dag() and text retrieval run in your browser against synthetic orders and fixed rules. No model, production API or plugin runs here.')}</p>
  <fieldset id="cases"><legend>${t('切换场景即可运行', 'Choose a scenario to run')}</legend>
  ${cases.map((label, i) => `<button type="button" data-case="${assets[i]}" aria-pressed="${i === 0}">${label}</button>`).join('')}</fieldset>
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
  <section class="downloads install-card" id="downloads">${sdkInstall(c)}</section>
  <section class="downloads install-card"><h2>GitHub Releases · ${version}</h2>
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
