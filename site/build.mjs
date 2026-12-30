import { previewDownload } from './preview-download.mjs'
import { readFileSync, mkdirSync, writeFileSync, copyFileSync, existsSync, cpSync } from 'node:fs'
import { resolve, join, dirname, posix } from 'node:path'
import { createHash } from 'node:crypto'
import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js'
import { docsHome, docsNav, methodIndex, oldFragments, splitGuide } from './docs.mjs'
import { apiReference } from './api-docs.mjs'
import { groups, articles, sourceFor } from './content.mjs'
import { buildConnect, buildDirectory, connector } from './connect.mjs'
import { onlineKnowledge, onlineMarket } from './standalone.mjs'
import { flow } from './flow.mjs'
import { templateHub } from './templates.mjs'
import { buildPrivateKit, deployment } from './deployment.mjs'
import { buildBatch } from './batch.mjs'
import { compatibility } from './compatibility.mjs'
import { quality, buildQuality } from './quality.mjs'
import { pilots } from './pilots.mjs'
import { acceptance,buildAcceptance } from './acceptance.mjs'
import { knowledgePreview, knowledgePreviewTitle } from './knowledge-preview.mjs'
import { buildDemo } from './bundle.mjs'
import { renderShell, landing, preview, readingList, icon } from './layout.mjs'
import { catalog } from './tour-catalog.mjs'
import { directoryDescription, directoryTitle, pageTourLinks, tourAnchor, tourIds, toursDirectory } from './tours.mjs'

const repo = resolve(import.meta.dirname, '..')
const source = (file) => readFileSync(join(repo, file), 'utf8')
const config = JSON.parse(source('site/preview.json'))
const version = 'v' + config.version
const sourceVersion = 'v' + JSON.parse(source('package.json')).version
// Registry availability is independent of the GitHub assets used by project downloads.
const npm = JSON.parse(source('site/npm.json'))
if (
  typeof npm.version !== 'string' || !/^\d+\.\d+\.\d+(?:-dev\.\d+)?$/.test(npm.version) ||
  typeof npm.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(npm.sourceCommit) ||
  (npm.clientVersion !== undefined && (typeof npm.clientVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(npm.clientVersion))) ||
  (npm.clientPublished !== undefined && (typeof npm.clientPublished !== 'boolean' || !npm.clientVersion)) ||
  typeof npm.studioPublished !== 'boolean' ||
  typeof npm.published !== 'boolean'
) throw Error('Expected an explicit npm version, source commit and publication status')
const base = '/dsh-app-sdk/'
const origin = 'https://yuhangwu97.github.io'
const github = 'https://github.com/yuhangwu97/dsh-app-sdk'
const release = github + '/releases/tag/' + version
const download = github + '/releases/download/' + version + '/'
const out = resolve(process.env.SITE_OUT || 'dist')
const put = (name, data) => {
  const target = join(out, name)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
}
const esc = (str) =>
  String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
for (const file of ['rag-preview.mjs', 'rag-preview.studio.json'])
  put('downloads/' + file, source('examples/' + file))
put('downloads/studio-knowledge-workflow.test.mjs', source('test/studio-knowledge-published.test.mjs'))
const resources = {
  'plugin-directory.html': 'preview/plugins/offline.html',
  'knowledge-check.html': 'preview/knowledge/offline.html',
  'compatibility.json': 'assets/compatibility.json',
  'community-checks.json': 'assets/community-checks.json',
}
let receipts, catalogChecks
for (const [name, file] of Object.entries(resources)) {
  const bytes = process.env.DSH_RELEASE_DIR
    ? readFileSync(join(process.env.DSH_RELEASE_DIR, name))
    : await previewDownload(download + name, 90000)
  if (createHash('sha256').update(bytes).digest('hex') !== config.assets[name])
    throw Error('Release checksum mismatch: ' + name)
  put(file, bytes)
  if (name === 'plugin-directory.html') {
    buildDirectory({
      bytes,
      source,
      put: (path, value) => put(path, path === 'preview/plugins/index.html' ? onlineMarket(value, base, icon) : value),
    })
  }
  if (name === 'knowledge-check.html')
    put('preview/knowledge/index.html', onlineKnowledge(bytes.toString('utf8'), base, icon))
  if (name === 'compatibility.json') catalogChecks = JSON.parse(bytes)
  if (name === 'community-checks.json') receipts = JSON.parse(bytes)
}
cpSync(join(repo, 'site/assets'), join(out, 'assets'), { recursive: true })
cpSync(join(repo, 'docs/assets'), join(out, 'assets/docs'), { recursive: true })
const specs = ['openapi.json', 'composed.openapi.json', 'conversations.openapi.json', 'inbox.openapi.json', 'app-live-results.json', 'app-load-results.json']
for (const file of specs) copyFileSync(join(repo, 'docs', file), join(out, file))
await buildDemo(join(out, 'assets/demo.js'))
await buildQuality(out)
await buildAcceptance(out)
const kit = buildPrivateKit({ source, put })
await buildBatch({ source, put, receipts })
await buildConnect(out, { config, source, put })
put('.nojekyll', '')
const articlesFile = (item, lang) =>
  'site/articles/' + item.id + (lang === 'en' ? '.en' : '') + '.md'
const pages = groups.flatMap(([group, rows, symbol]) =>
  rows.map((row) => ({ id: row[0], title: row.slice(1, 3), group, symbol, row })),
)
const slug = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replaceAll(' ', '-')
const sitemap = []
const routes = new Map()
for (const lang of ['zh', 'en']) {
  for (const page of pages) {
    const f = sourceFor(page.row, lang)
    routes.set(f, { to: 'docs/' + page.id + '/', lang: routes.has(f) ? '' : lang })
  }
  for (const art of articles)
    routes.set(articlesFile(art, lang), { to: 'articles/' + art.id + '/', lang })
}
routes.set('README.md', { to: '', lang: 'zh' })
routes.set('README.zh-CN.md', { to: '', lang: 'zh' })
routes.set('README.en.md', { to: '', lang: 'en' })

function renderer(file, home, t, aliases) {
  const ids = new Set()
  const fragments = []
  const headingText = (tokens, i) => tokens[i + 1].content.replace(/[`*]/g, '')
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false })
  function target(raw) {
    if (raw.startsWith(origin + base)) return raw.slice(origin.length)
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(raw) || raw.startsWith('#')) return raw
    const [name, anchor] = raw.split('#')
    const disk = posix.normalize(posix.join(posix.dirname(file), decodeURIComponent(name)))
    const hash = anchor ? '#' + anchor : ''
    if (specs.some(file => disk === 'docs/' + file)) return base + disk.slice('docs/'.length)
    if (disk.startsWith('docs/assets/')) return base + 'assets/docs/' + disk.slice('docs/assets/'.length)
    const match = routes.get(disk)
    if (match) {
      const localized = match.lang === 'en' && home === base && match.to.startsWith('docs/') &&
        !disk.endsWith('.zh-CN.md') && disk !== file.replace('.zh-CN.md', '.md')
      return (match.lang && !localized ? base + (match.lang === 'en' ? 'en/' : '') : home) + match.to + hash
    }
    if (!existsSync(join(repo, disk)) || disk.startsWith('..'))
      throw Error(file + ' missing target ' + disk)
    return github + '/blob/main/' + disk + hash
  }
  for (const rule of ['link_open', 'image']) {
    const original = md.renderer.rules[rule]
    md.renderer.rules[rule] = (tokens, i, opts, env, self) => {
      const token = tokens[i],
        attr = rule === 'image' ? 'src' : 'href'
      token.attrSet(attr, target(token.attrGet(attr)))
      return original ? original(tokens, i, opts, env, self) : self.renderToken(tokens, i, opts)
    }
  }
  md.renderer.rules.heading_open = (tokens, i) => {
    const token = tokens[i],
      text = headingText(tokens, i),
      id = token.attrGet('id')
    const legacy = fragments.filter(([,dest]) => dest === id)
      .map(([key]) => '<span class="old-fragment" id="' + esc(key) + '"></span>').join('')
    const style = file === 'docs/openapi.json' && /^POST \//.test(text) ? ' class="endpoint-heading"' : ''
    return (
      legacy + '<' +
      token.tag +
      ' id="' +
      esc(id) +
      '"' + style + '><a class="anchor" href="#' +
      encodeURIComponent(id) +
      '" aria-label="' +
      esc(text) +
      '">#</a>'
    )
  }
  md.renderer.rules.fence = (tokens, i) => {
    const token = tokens[i],
      lang = token.info.trim().split(/\s/)[0] || 'text'
    const code = hljs.getLanguage(lang)
      ? hljs.highlight(token.content, { language: lang }).value
      : esc(token.content)
    return `<div class="snippet"><div><span>${esc(lang)}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code>${code}</code></pre></div>`
  }
  md.renderer.rules.table_open = () =>
    `<div class="table-scroll" tabindex="0" role="region" aria-label="${t('表格，可横向滚动', 'Horizontally scrollable table')}"><table>`
  md.renderer.rules.table_close = () => '</table></div>'

  return (sections) => {
    const parsed = sections.map(source => {
      const env = {}
      const tokens = md.parse(source, env)
      const headings = []
      for (const [i, token] of tokens.entries()) {
        if (token.type !== 'heading_open') continue
        const text = headingText(tokens, i)
        const baseId = slug(text)
        let id = baseId, index = 0
        while (ids.has(id)) id = baseId + '-' + ++index
        ids.add(id)
        token.attrSet('id', id)
        if (token.tag === 'h2' || token.tag === 'h3') headings.push({ text, id, tag: token.tag, line: token.map[0] })
      }
      return { env, tokens, headings, lines: source.split('\n') }
    })

    // Keep headings and configured aliases ahead of explicit markers, across both sections.
    fragments.push(...Object.entries(aliases || {}).filter(([id, dest]) => !ids.has(id) && ids.has(dest)))
    const usedIds = new Set([...ids, ...fragments.map(([id]) => id)])
    return parsed.map(({ env, tokens, headings, lines }) => {
      for (let i = 0; i + 3 < tokens.length; i++) {
        const paragraph = tokens[i]
        if (paragraph.type !== 'paragraph_open' || paragraph.level !== 0) continue
        const [line, end] = paragraph.map
        const inline = tokens[i + 1], heading = tokens[i + 3]
        if (end !== line + 1 || heading.type !== 'heading_open' || heading.map[0] !== end ||
            inline.type !== 'inline' || inline.children.length !== 1 || inline.children[0].type !== 'text') continue

        // The raw inline content distinguishes a literal marker from an escaped example.
        const id = /^<a id="([\p{L}\p{M}\p{N}_-]+)"><\/a>$/u.exec(inline.content)?.[1]
        if (!id) continue
        if (!usedIds.has(id)) {
          usedIds.add(id)
          fragments.push([id, heading.attrGet('id')])
        }
        lines[line] = ''
        tokens.splice(i, 3)
      }
      return { html: md.renderer.render(tokens, md.options, env), headings, lines }
    })
  }
}

for (const lang of ['zh', 'en']) {
  const t = (zh, en) => (lang === 'en' ? en : zh)
  const home = base + t('', 'en/'),
    other = base + t('en/', '')
  const search = []
  const ctx = {
    kit,
    lang,
    t,
    source,
    icon,
    catalogChecks,
    base,
    home,
    other,
    github,
    release,
    download,
    version,
    sourceVersion,
    npm,
    communityDate: new Date(receipts.checkedAt).toISOString().slice(0, 10),
    receipts,
    esc,
    articles,
    highlight: (code, language) =>
      hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : esc(code),
  }
  const product = t('基于 DeepSeek Harness 的企业级 AI Agent 应用 SDK + 薄 DSH 能力治理层', 'Enterprise AI agent application SDK on DeepSeek Harness + thin DSH capability governance layer')
  const description = t(
    '像普通 SDK 一样构建 Agent、应用、网关与审批流，并在策略、审批、配额、审计与 Studio 下安全接入 DSH 插件/连接器生态能力。',
    'Build agents, apps, gateways and approval flows like a normal SDK — and bring DSH plugin/connector ecosystem capabilities under policy, approval, quota, audit and Studio control.',
  )
  function page(path, title, body, desc = description) {
    const url = home + path
    put(url.slice(base.length) + 'index.html', renderShell({ ...ctx, path, title, body, desc, origin }))
    sitemap.push(origin + url)
  }
  const add = (url, title, group, body) =>
    search.push({ url: home + url, title, group, body: body.replace(/[\s#*`|]+/g, ' ').trim() })
  page('', product, landing(ctx))
  const toursTitle = t(...directoryTitle)
  const toursDescription = t(...directoryDescription)
  page('tours/', toursTitle, toursDirectory(ctx), toursDescription)
  const docsTitle = t('开发文档', 'Documentation')
  page('docs/', docsTitle, docsHome(ctx))
  add('docs/', docsTitle, 'DSH App SDK', t('文档目录 入门 SDK 开发指南', 'Documentation index and tutorials'))
  const playgroundTitle = t('在线演练', 'Playground')
  page('preview/', playgroundTitle, preview(ctx))
  const knowledgeTitle = t(...knowledgePreviewTitle)
  page('preview/knowledge-preview/', knowledgeTitle, knowledgePreview(ctx))
  add('preview/knowledge-preview/', knowledgeTitle, sourceVersion, 'Dify RAGFlow HTTP RAG Studio SDK')
  add(
    'preview/#downloads',
    t('安装固定版控制台', 'Install the pinned console'),
    'Node.js · ' + npm.version,
    (npm.published
      ? t('已发布到 npm', 'Published on npm')
      : config.version === npm.version
        ? t('从 GitHub 下载 TGZ，npm 待发布', 'Download the GitHub TGZ, npm publication pending')
        : t('npm 待发布，使用源码构建', 'npm publication pending, build from source')) +
      ' @yuhangwu97/dsh-app-sdk console ' +
      (npm.published || config.version === npm.version
        ? 'GitHub Releases v' + npm.version
        : 'source ' + npm.sourceCommit.slice(0, 7)) +
      (npm.clientVersion ? ' @yuhangwu97/dsh-app-client@' + npm.clientVersion + (npm.clientPublished ? ' npm' : ' GitHub Release') : ''),
  )
  const starter = t('生成插件示例项目', 'Build a plugin starter')
  const intro = t(
    '选择 DSH 插件和编程语言，下载带自动检测的 TypeScript / Node.js、Go 或 Python 项目。',
    'Download a DSH plugin starter for Node.js, Go or Python with automated compatibility checks.',
  )
  page('preview/connect/', starter, connector(ctx), intro)
  add('preview/connect/', starter, version, intro + ' ZIP npm GitHub')
  for (const [path, title, render, summary] of [
    ['acceptance', t('企业验收中心', 'Enterprise checks'), acceptance,
      t('打开本地验收报告，区分合成测试和目标环境检查。', 'Review local reports and target environment checks.')],
    ['pilots', t('行业试点与连接器','Industry pilots and connectors'), pilots,
      t('九个行业规则、飞书、Gitea、OpenAPI 与 PostgreSQL。','Nine pilots with Feishu, Gitea, OpenAPI and PostgreSQL.')],
    ['quality',t('知识验收实验室','Knowledge test lab'), quality,
      t('按用户与日期评测召回、版本和越权。','Check retrieval, dates, policy revisions and reader access.')],
    [
      'deploy',
      t('企业私有化部署', 'Private deployment'),
      deployment,
      t(
        '下载 Docker Compose 部署包，验收双租户检索、权限与数据持久化。',
        'Deploy with Docker Compose and verify tenant isolation, grants and persistence.',
      ),
    ],
    [
      'workflow',
      t('可视化工作流编排', 'Workflow builder'),
      flow,
      t(
        '编辑 DAG 并试跑，导出 TypeScript / Node.js、Go 或 Python 项目。',
        'Edit and test a DAG, then export Node.js, Go or Python projects.',
      ),
    ],
    [
      'templates',
      t('企业应用模板中心', 'Enterprise templates'),
      templateHub,
      t(
        '编辑并下载知识助手、智能客服、审批助手项目。',
        'Configure and download knowledge, customer service and approval assistants.',
      ),
    ],
    [
      'compatibility',
      t('插件兼容性认证中心', 'Plugin compatibility center'),
      compatibility,
      t(
        '批量核对插件安装、工具发现和调用结果，查看本地检测报告。',
        'Batch check plugin installation, discovery and calls. Inspect local reports.',
      ),
    ],
  ]) {
    const url = 'preview/' + path + '/'
    page(url, title, render(ctx), summary)
    add(url, title, ['acceptance','pilots','quality','deploy'].includes(path) ? sourceVersion : version, summary)
  }
  page('articles/', t('技术文章', 'Engineering notes'), readingList(ctx))
  add(
    'preview/',
    playgroundTitle,
    version,
    'SDK download 下载 demo DAG workflow 插件市场 工作流 知识库验收台 运行示例',
  )
  for (const [id, zh, en] of [
    ['plugins', '插件市场', 'Plugin directory'],
    ['knowledge', '知识库验收台', 'Knowledge Check'],
  ]) {
    search.push({
      url: base + 'preview/' + id + '/',
      title: t(zh, en),
      group: version,
      body: zh + ' ' + en + ' browser 试用',
    })
  }
  for (const kind of ['docs', 'articles']) {
    const collection = kind === 'docs' ? pages : articles,
      isDoc = kind === 'docs'
    const name = t(...(isDoc ? ['开发文档', 'Documentation'] : ['技术文章', 'Engineering notes']))
    const pathFor = (item) => kind + '/' + item.id + '/'
    for (const [index, entry] of collection.entries()) {
      const file = isDoc ? sourceFor(entry.row, lang) : articlesFile(entry, lang)
      const title = t(...entry.title),
        topic = t(...(entry.group || entry.topic))
      const body = (file === 'docs/openapi.json' ? apiReference(JSON.parse(source(file)), t) : source(file))
        .replace(/^# [^\n]+\n+/, '')
        .trim()
      const aliases = isDoc && lang === 'zh' ? oldFragments[entry.id] : undefined
      const [primary, supplement, label] = isDoc ? splitGuide(entry.id, body, file, t) : [body]
      const render = renderer(file, home, t, aliases)
      const [mainSection, extraSection] = render(supplement ? [primary, supplement] : [primary])
      // Use parsed heading locations so Markdown inside a code example stays searchable in its section.
      const renderSection = ({ html, headings: toc, lines }, isMain) => {
        const headings = toc.filter(v => v.tag === 'h2')
        if (isMain) {
          const intro = lines.slice(0, headings[0]?.line).join(' ')
          const keywords = entry.id === 'quickstart' ? ' ZIP TGZ npm install dsh-app init enterprise 工作台' : ''
          add(pathFor(entry), title, topic, intro + keywords)
        }
        headings.forEach((anchor, i) => {
          const caption = /^中文(说明|接入|指南)$/.test(anchor.text) ? title : anchor.text
          const part = lines.slice(anchor.line, headings[i + 1]?.line).join(' ')
          add(pathFor(entry) + '#' + encodeURIComponent(anchor.id), caption, title, part)
        })
        return html
      }
      const indexHtml = entry.id === 'reference' ? methodIndex(ctx, slug) : ''
      const primaryHtml = indexHtml + renderSection(mainSection, true)
      const mainToc = mainSection.headings.filter(v => !/^中文(说明|接入|指南)$/.test(v.text))
      const reference = extraSection
        ? `<details class="reference"><summary>${icon('book')}${label}${icon('down')}</summary>${renderSection(extraSection, false)}</details>` : ''
      const refersBack = lang === 'zh' && entry.id !== 'quickstart' && /上方|上面|上文|文首|上述/.test(primary)
      const html = refersBack ? reference + primaryHtml : primaryHtml + reference
      const path = pathFor(entry)
      const back = home + (isDoc ? 'docs/' : 'articles/')
      const sidebar = isDoc ? docsNav(ctx, entry.id) :
        `<button type="button" class="doc-toggle" aria-controls="docnav" aria-expanded="false">${icon('menu')}${name}${icon('down')}</button>
        <aside class="docnav" id="docnav"><nav aria-label="${name}">
          <a href="${back}">${icon('book')}${t('全部文章', 'All articles')}</a>
          ${collection.map(item => `<a href="${home + pathFor(item)}"${item === entry ? ' class="active" aria-current="page"' : ''}>${esc(t(...item.title))}</a>`).join('')}
        </nav></aside>`
      const section = isDoc ? `<a href="${back}#group-${entry.symbol}">${esc(topic)}</a>` : `<span>${esc(topic)}</span>`
      const nav = `<nav class="breadcrumbs" aria-label="${t('当前位置', 'Breadcrumb')}"><a href="${back}">${name}</a>${icon('next')}${section}</nav>`
      const tocLinks = [
        indexHtml ? `<a class="h2" href="#sdk-method-index">${t('SDK 方法速查', 'SDK method index')}</a>` : '',
        ...mainToc.map(({ text, id, tag }) =>
          `<a class="${tag}" href="#${encodeURIComponent(id)}">${esc(text)}</a>`),
      ].join('')
      const outlineLabel = t('本页内容', 'On this page')
      const local = tocLinks ? `<details class="local-outline"><summary>${icon('doc')}${outlineLabel}${icon('down')}</summary><nav aria-label="${outlineLabel}">${tocLinks}</nav></details>` : ''
      const sourceLink = `<a class="source" href="${github}/blob/main/${file}">${icon('source')} ${t('查看源文件', 'View source')}</a>`
      const sibling = (item, cls, dir) =>
        `<a class="${cls}" href="${home + pathFor(item)}"><small>${dir}</small><span>${esc(t(...item.title))}</span></a>`
      const previous = collection[index - 1]
      const following = collection[index + 1]
      const siblings = [
        previous && previous.group === entry.group ? sibling(previous, 'prev', t('上一篇', 'Previous')) : '',
        following && following.group === entry.group ? sibling(following, 'next', t('下一篇', 'Next')) : '',
      ].join('')
      const footer = siblings ? `<nav class="siblings" aria-label="${t('相邻页面', 'Adjacent pages')}">${siblings}</nav>` : ''
      const backLink = isDoc
        ? `<a class="doc-back" href="${back}#directory">${icon('book')} ${t('浏览全部文档', 'Browse all guides')}</a>`
        : `<a class="doc-back" href="${home}preview/">${icon('terminal')} ${playgroundTitle}</a>`
      page(
        path,
        title,
        `<main class="docs wrap ${isDoc ? '' : 'reading'}" id="main">
      ${sidebar}
      <article class="prose">
        <div class="doc-heading">${nav}<h1>${esc(title)}</h1>${entry.readTime ? `<p class="article-time">${esc(t(...entry.readTime))}</p>` : ''}
          ${pageTourLinks(ctx, path, { showTitle: true })}
        </div>
        ${local}${html}
        <div class="doc-footer">${backLink}${sourceLink}</div>
        ${footer}
      </article>
      ${tocLinks ? `<aside class="outline"><nav aria-label="${outlineLabel}"><h2>${outlineLabel}</h2>${tocLinks}</nav></aside>` : ''}
      </main>`,
        entry.blurb ? t(...entry.blurb) : title + ' · ' + description,
      )
    }
  }
  add('tours/', toursTitle, 'DSH App SDK', toursDescription)
  for (const id of tourIds) {
    const [zh, en] = catalog[id].title
    add(`tours/#${tourAnchor(id)}`, t(`${zh}演示`, `${en} demo`), toursTitle, t(...catalog[id].summary))
  }
  put(home.slice(base.length) + 'search.json', JSON.stringify(search))
  if (lang === 'zh') {
    const missing = [
      [home, 'zh-CN', '请求的页面可能已移动。请从文档目录继续查找。', '文档目录', '快速开始', '返回首页'],
      [other, 'en', 'This page may have moved. Find the guide in the documentation directory.', 'Documentation', 'Quickstart', 'Home'],
    ]
    put(
      '404.html',
      renderShell({
        ...ctx,
        path: '',
        origin,
        notFound: true,
        title: '404',
        desc: description,
        body: `<main class="wrap not-found" id="main">
          <p class="error-code">404</p>
          <h1>找不到页面 <span lang="en">Page not found</span></h1>
          <div class="error-options">
            ${missing.map(([root, locale, message, directory, quickstart, start]) => `<section lang="${locale}">
              <p>${message}</p>
              <div class="buttons">
                <a class="btn" href="${root}docs/#directory">${directory}${icon('arrow')}</a>
                <a class="doc-link" href="${root}docs/quickstart/">${quickstart}${icon('next')}</a>
                <a class="doc-link" href="${root}">${start}${icon('next')}</a>
              </div>
            </section>`).join('')}
          </div>
        </main>`,
      }),
    )
  }
}
put(
  'sitemap.xml',
  '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    sitemap.map((url) => '<url><loc>' + esc(url) + '</loc></url>').join('') +
    '</urlset>',
)
console.log('Built ' + sitemap.length + ' site pages and both interactive labs')
