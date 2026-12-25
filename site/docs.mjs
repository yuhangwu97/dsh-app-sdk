import { apiPages, applicationPages, groups, studioPages, sourceFor } from './content.mjs'
import { pageTourLinks } from './tours.mjs'

export function docsNav({ home, t, icon }, pageId = '') {
  const active = id => id === pageId ? ' class="active" aria-current="page"' : ''
  const name = t('文档目录', 'Browse documentation')
  const sections = groups.map(([label, rows, symbol], index) => {
    const current = rows.some(([id]) => id === pageId)
    const open = current || (!pageId && index === 0)
    const links = rows.map(([id, zh, en]) =>
      `<a href="${home}docs/${id}/"${active(id)}>${t(zh, en)}</a>`).join('')
    return `<details${current ? ' class="current-group"' : ''}${open ? ' open' : ''}><summary>${icon(symbol)}<span>${t(...label)}</span>${icon('next')}</summary>${links}</details>`
  }).join('')
  return `<button type="button" class="doc-toggle" aria-controls="docnav" aria-expanded="false">${icon('menu')}${name}${icon('down')}</button>
    <aside class="docnav" id="docnav"><nav aria-label="${name}">
      <a href="${home}docs/"${active('')}>${icon('book')}${t('文档首页', 'Documentation home')}</a>
      ${sections}
    </nav></aside>`
}

export function docsHome(c) {
  const { home, base, t, icon, version, npm, esc } = c
  const url = id => home + 'docs/' + id + '/'
  const links = new Map(groups.flatMap(([, rows]) => rows.map(([id, zh, en]) => [id, t(zh, en)])))
  const guide = (id, label = links.get(id), anchor = '') =>
    `<a href="${url(id)}${anchor ? '#' + encodeURIComponent(anchor) : ''}">${esc(label)}${icon('next')}</a>`
  const tasks = [
    ['shield', '0.14.0 写护栏与新特性', '0.14.0 Guardrails & New Features', [
      ['guardrails-package', t('独立写护栏包（AI SDK / LangGraph / MCP）', 'Standalone guardrails package')],
      ['erp-integration-30min', t('30 分钟接入 ERP（采购审批 + 飞书）', 'Connect ERP in 30 minutes')],
      ['middleware', t('工具与模型中间件（wrapTool / wrapModel）', 'Tool and model middleware')],
      ['eval', t('Eval 基准评测与 dsh-app eval', 'Eval benchmarks and CLI')],
      ['a2a-mcp-server', t('A2A Server 与 MCP Server 模式', 'A2A and MCP server modes')],
      ['edge-serverless', t('Edge / Serverless Web Fetch 处理器', 'Edge and serverless handlers')],
      ['trace-observability', t('Trace 时间线、回溯与成本归因', 'Trace timeline and cost attribution')],
    ]],
    ['order', '业务流程', 'Business workflows', [
      ['replenishment', t('智能补货与两级审批', 'Replenish stock with review')],
      ['business', t('接入办公智能体', 'Connect an office agent')],
      ['refund', t('完成订单退款', 'Complete a refund')],
      ['task-client', t('跟踪审批回执', 'Follow approval receipts'), 'followapproval'],
    ]],
    ['terminal', '服务端开发', 'Server development', [
      ['app-presets', t('选择应用预设', 'Choose an app preset'), 'createapp'],
      ['composed-app', t('组合知识、记忆与工具', 'Compose knowledge, memory and tools'), 'createapp'],
      ['composed-app', t('生成结构化数据', 'Generate typed data'), 'appgenerate'],
      ['openapi-tools', t('运行 OpenAPI 向导', 'Run the OpenAPI wizard'), t('openapi-接入向导', 'openapi-setup-wizard')],
      ['openapi-tools', t('接入 OpenAPI', 'Connect OpenAPI'), 'openapi'],
      ['app-extensions', t('加载 DSH 扩展', 'Load DSH extensions'), 'loadextensions'],
      ['dev-tools', t('本地调试', 'Debug locally'), 'dsh-app-dev'],
    ]],
    ['source', '浏览器集成', 'Browser integration', [
      ['light-client', t('安装轻量客户端', 'Install the browser client')],
      ['chat-ui', t('嵌入 React 或 Vue 聊天组件', 'Embed React or Vue chat'), 'dshchat'],
      ['chat-ui', t('收集表单和附件', 'Collect forms and files'), t('会话恢复与动态表单', 'persistent-chat-and-follow-up-forms')],
      ['chat-ui', t('展示业务卡片', 'Render business cards'), t('业务卡片', 'business-cards')],
      ['openapi-tools', t('生成 React 或 Vue 组件', 'Generate React or Vue components'), t('生成-react-和-vue-业务界面', 'generate-react-and-vue-views')],
      ['refund', t('恢复原会话', 'Restore a conversation'), 'clientconversations'],
      ['task-client', t('刷新后查看任务', 'Restore a task after reload'), 'usedshtask'],
    ]],
    ['activity', '运行与评测', 'Execution and evaluation', [
      ['runtime-events', t('接收流式事件', 'Stream events'), 'appstream'],
      ['tool-approval', t('审批并恢复执行', 'Approve and resume'), 'appresume'],
      ['app-worker', t('调度与恢复长任务', 'Schedule and recover tasks'), 'createapptasks'],
      ['app-production', t('对比评测结果', 'Compare evaluations'), 'evaluateapp'],
    ]],
  ]
  const paths = [
    ['book', '接入企业知识库', 'Search company documents',
      '导入手册、检查读者权限，比较不同检索方式和重排效果。',
      'Import files, verify access and compare results before and after reranking.',
      ['library', 'library-import', 'vectors', 'rag']],
    ['workflow', '编排与发布应用', 'Design and publish apps',
      '设置变量、条件与人工复核，分发模板并小范围发布。',
      'Map inputs, add conditions and reviews, share templates and stage a release.',
      ['studio', 'flow-controls', 'exchange', 'publishing']],
    ['activity', '自动执行与恢复', 'Automate and resume',
      '按时间或外部事件触发应用，处理失败任务，恢复暂停的流程。',
      'Run by time or event, reconcile failed jobs and resume paused workflows.',
      ['schedules', 'webhooks', 'queue', 'recovery']],
    ['shield', '接入企业系统', 'Connect enterprise systems',
      '绑定组织与员工身份，给业务服务签发密钥，配置模型路由。',
      'Connect a directory, sign employees in, issue service keys and route models.',
      ['onboarding', 'sso', 'api-keys', 'model-gateway']],
    ['plug', '选择连接器与插件', 'Connectors and plugins',
      '为企业工具配置授权，锁定社区插件版本或自行开发。',
      'Authorize enterprise tools, pin reviewed plugins or build your own.',
      ['connector-market', 'community', 'extensions', 'plugin-development']],
    ['layers', '部署与排障', 'Deploy and troubleshoot',
      '部署工作台，查看运行指标，按请求号排查失败节点和用量。',
      'Deploy Studio, review metrics and trace failures and usage by request ID.',
      ['studio-deploy', 'operations', 'runs', 'model-center']],
  ]
  const languages = [
    ['node-api', 'TypeScript / Node.js', '构建服务端应用', 'Build a server application'],
    ['go', 'Go', '调用网关或进程内运行', 'Call the gateway or run in-process'],
    ['python', 'Python', '调用网关或进程内运行', 'Call the gateway or run in-process'],
    ['http', 'HTTP / SSE', '发送请求并处理事件', 'Send requests and handle events'],
  ]
  const disclosure = (symbol, label, content) =>
    `<details class="task-guide"><summary>${icon(symbol)}<span>${label}</span>${icon('down')}</summary>${content}</details>`
  const coreStatus = npm.published
    ? 'npm'
    : version === 'v' + npm.version
      ? 'GitHub Release'
      : t('从源码构建', 'Build from source')
  return `<main class="docs wrap docs-home" id="main">
  ${docsNav(c)}
  <div class="docs-content">
    <div class="docs-title">
      <h1>${t('开发文档', 'Documentation')}</h1>
      <p>${t('安装 DSH App SDK，接入业务工具和知识库，构建自己的智能体应用。', 'Install DSH App SDK and build agents with your business tools and knowledge sources.')}</p>
      ${pageTourLinks(c, 'docs/')}
      <a class="doc-link" href="#directory">${icon('search')}${t('检索全部文档', 'Search all guides')}${icon('down')}</a>
    </div>
    <section class="doc-section">
      <h2>${t('首次使用', 'Get started')}</h2>
      <div class="doc-start">
        <div class="start-panel">
          <h3>${icon('rocket')}${t('SDK 快速开始', 'SDK quickstart')}</h3>
          <p>${t('使用 Node.js 24.22.3+/26.13.1+（DSH 运行时；核心/宿主模式支持 22+）运行本地订单助手。示例无需模型密钥。', 'Run a local order assistant with Node.js 24.22.3+/26.13.1+ (DSH runtime; core/host-only use supports 22+). The example needs no model key.')}</p>
          <a class="btn primary" href="${url('quickstart')}">${t('开始安装', 'Install the SDK')}${icon('arrow')}</a>
        </div>
        <div class="start-reference">
          <h3>${icon('source')}${t('API 参考', 'API reference')}</h3>
          <ul class="doc-link-list">
            <li>${guide('reference', t('SDK 方法速查', 'SDK method index'))}</li>
            <li>${guide('api', t('HTTP 接口与错误码', 'HTTP endpoints and errors'))}</li>
          </ul>
        </div>
      </div>
      <div class="doc-release">
        <span>${t('核心与伴随包', 'Core & companions')} <code>0.14.0</code> · ${coreStatus}</span>
        <span>${t('模板预览包', 'Template preview')} <code>${version}</code></span>
        <a class="doc-link" href="${url('distribution')}">${t('版本与校验', 'Versions and checksums')}${icon('next')}</a>
        <a class="doc-link" href="${url('unreleased')}">${t('0.14.0 特性明细', '0.14.0 feature notes')}${icon('next')}</a>
        <a class="doc-link" href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md">${t('文档索引', 'Documentation index')}${icon('next')}</a>
      </div>
    </section>
    <section class="doc-section doc-languages">
      <h2>${t('按语言接入', 'Choose your language')}</h2>
      <ul>
        ${languages.map(([id, name, zh, en]) => `<li><a href="${url(id)}"><strong>${name}</strong><span>${t(zh, en)}</span>${icon('next')}</a></li>`).join('')}
      </ul>
      ${npm.clientVersion ? `<p>${t('连接已有网关可使用', 'For an existing gateway, use')} <a href="${url('light-client')}"><code>@yuhangwu97/dsh-app-client@${npm.clientVersion}</code></a> · ${npm.clientPublished ? 'npm' : 'GitHub Release'}</p>` : ''}
    </section>
    <section class="doc-section">
      <h2>${t('常用任务', 'Common tasks')}</h2>
      <div class="task-routes">
        ${tasks.map(([symbol, zh, en, rows]) => disclosure(symbol, t(zh, en), `<ul class="doc-link-list">${rows.map(row => `<li>${guide(...row)}</li>`).join('')}</ul>`)).join('')}
      </div>
    </section>
    <section class="doc-section">
      <h2>${t('企业工作台', 'Enterprise Studio')}</h2>
      <div class="studio-guide">
        <div>
          <p>${t('在画布上编排智能体，发布工作流，再用员工身份提交一份工单。', 'Arrange agents on the canvas, publish the workflow and submit a ticket as an employee.')}</p>
          <div class="buttons">
            <a class="btn" href="${url('studio')}">${t('工作台教程', 'Studio tutorial')}${icon('arrow')}</a>
            <a class="doc-link" href="${base}downloads/dsh-workspace.zip">${icon('download')}${t('下载工作空间 ZIP', 'Download workspace ZIP')}</a>
          </div>
        </div>
        <a href="${url('publishing')}" class="start-image"><img src="${base}assets/docs/studio-canvas.png" width="1440" height="1000" loading="lazy" alt="${t('工作台画布与发布中心', 'Studio canvas and release center')}"></a>
      </div>
      <div class="task-routes">
        ${paths.map(([symbol, zh, en, intro, introEn, ids]) => disclosure(symbol, t(zh, en), `<p>${t(intro, introEn)}</p><ul class="doc-link-list">${ids.map(id => `<li>${guide(id)}</li>`).join('')}</ul>`)).join('')}
      </div>
    </section>
    <section class="doc-section doc-index" id="directory">
      <div class="directory-heading"><h2>${t('全部文档', 'All guides')}</h2><span>${t(`${links.size} 篇`, `${links.size} guides`)}</span></div>
      <div class="directory-search" hidden><label>
        ${icon('search')}<input type="search" id="directory-filter" aria-label="${t('筛选全部文档', 'Filter all guides')}" placeholder="${t('按标题或主题筛选', 'Filter by title or topic')}" autocomplete="off">
      </label></div>
      <div class="directory-groups">
        ${groups.map(([name, rows, symbol], index) => `<details id="group-${symbol}"${index === 0 ? ' open' : ''}>
          <summary>${icon(symbol)}<span>${t(...name)}</span>${icon('down')}</summary>
          <ul>${rows.map(([id, zh, en]) => `<li data-terms="${esc([id, zh, en, ...name].join(' '))}">${guide(id)}</li>`).join('')}</ul>
        </details>`).join('')}
      </div>
      <p role="status" hidden>${t('没有匹配的文档。请试试其他关键词。', 'No guides match. Try another search term.')}</p>
    </section>
  </div>
  <script type="module">
    const input = document.getElementById('directory-filter')
    const directory = input.closest('.doc-index')
    const groups = [...directory.querySelectorAll('details')]
    const status = directory.querySelector('[role="status"]')
    let expanded

    function filterGuides() {
      const terms = input.value.trim().toLowerCase().split(/\\s+/).filter(Boolean)
      if (terms.length && !expanded) expanded = groups.map(group => group.open)
      for (const [index, group] of groups.entries()) {
        const guides = [...group.querySelectorAll('li')]
        for (const guide of guides) {
          guide.hidden = !terms.every(term => guide.dataset.terms.toLowerCase().includes(term))
        }
        group.hidden = guides.every(guide => guide.hidden)
        if (expanded) group.open = terms.length ? !group.hidden : expanded[index]
      }
      if (!terms.length) expanded = undefined
      status.hidden = groups.some(group => !group.hidden)
    }

    function revealGroup() {
      const group = groups.find(group => '#' + group.id === location.hash)
      if (!group) return
      if (group.hidden) {
        input.value = ''
        filterGuides()
        group.scrollIntoView()
      }
      group.open = true
    }

    input.closest('.directory-search').hidden = false
    input.addEventListener('input', filterGuides)
    filterGuides()
    window.addEventListener('hashchange', revealGroup)
    revealGroup()
  </script>
  </main>`
}

// A few bilingual sources have a complete localized section after the English reference.
// Keep both on the same URL for existing fragment links, but lead with the chosen language.
const translated = /^## (?:中文(?:说明|指南|接入|架构概览)|项目接入|接入指南|租户网关|真实模型联调|模型用量、调用追踪和费用估算)\s*$/m
export function splitGuide(id, body, file, t) {
  if (id === 'quickstart') {
    const offset = body.search(/^## (选择接入方式|Choose your integration)$/m)
    if (offset > 0) return [body.slice(0,offset), body.slice(offset), t('其他安装方式与业务示例', 'Alternative installs and examples')]
  }
  if (file.includes('.zh-CN.') || file.endsWith('openapi.json')) return [body]
  const marker = body.match(translated)
  if (!marker) return [body]
  const before = body.slice(0, marker.index).trim()
  const after = body.slice(marker.index).trim()
  // Shared appendices, e.g. RAG deployment checks, belong to both languages.
  const appendix = after.search(/^## .*(?: \/ |Live document check)/m)
  const localized = appendix > 0 ? after.slice(0, appendix) : after
  const extra = appendix > 0 ? '\n\n' + after.slice(appendix) : ''
  return t(
    [localized + extra, before, '英文原文与代码示例'],
    [before + extra, localized, '中文说明'],
  )
}

// Preserve bookmarked fragments when a shared reference gets a separate Chinese edition.
export const oldFragments = {
  'erp-integration-30min': {
    '2-run-the-offline-demo': '2-运行离线演示',
    '4-approval-policy-and-idempotency': '4-审批策略与幂等键',
  },
  'node-api': { 'use-it-in-an-existing-service': '将包引入现有应用' },
  community: {
    '中文说明': '选择安装方式',
    'try-a-calculation': '复用项目中的-npm-插件',
    'install-from-github': '从-github-安装',
    'embed-in-a-nodejs-application': '从共享清单中只加载已批准的包',
    'limit-a-shared-manifest-to-approved-plugins': '从共享清单中只加载已批准的包',
    'batch-compatibility-checks': '批量检测插件兼容性',
    'choose-a-source': '从哪里找插件',
    'reuse-a-reviewed-project': '项目接入和部署',
  },
  'plugin-compatibility': {
    'reuse-installed-npm-plugins': '复用已安装的-npm-插件',
    'run-the-sample': '生成报告',
    'reuse-the-manifest-in-your-application': '服务启动时复用清单',
    'add-your-plugin': '为关键工具添加回执检查',
    'interpret-and-share-results': '读懂结果',
  },
  workflow: {
    'try-a-delivery-estimate': '跑通配送预估',
    'compose-a-typed-workflow': '用-typescript-组装步骤',
    'failure-and-cancellation': '取消请求与处理失败',
  },
  checkpoint: {
    'host-responsibilities': '拆成三个业务入口',
    'decision-and-failure-semantics': '判断能否继续执行',
    'storage-contract': '选择可恢复的存储',
  },
}

// Method names are the reference pages' second-level headings. Reuse their URLs in both languages.
export function methodIndex({ home, t, icon, source, lang, esc }, slug) {
  const commands = {
    replenishment: ['app.replenish', 'dsh-app init replenishment'],
    'connector-mapping': ['defineConnector', 'dsh-app add business'],
    business: ['listBusinessOperations', 'dsh-app business', 'dsh-app init office'],
    refund: ['client.conversations', 'POST /v1/conversations', 'ctx.ask', 'client.conversations.review'],
    'chat-ui': ['DshChat', 'createReactChat', 'createVueChat'],
    'dev-tools': ['dsh-app dev', 'dsh-app dev'],
    'app-worker': ['createAppTasks', 'tasks.start', 'tasks.status', 'tasks.cancel', 'tasks.resume', 'tasks.close'],
    'app-production': ['evaluateApp', 'compareAppEvaluations'],
    sso: ['createEnterpriseSso', 'wrapConsole', 'wrapApp', 'revokeUser', 'GET /sso/login', 'GET /sso/callback', 'POST /sso/logout'],
    'api-keys': ['instance.manageApiKey', 'POST /api/keys', 'keyCreate', 'keyRotate', 'keyRevoke'],
    library: ['instance.inspect', 'POST /api/library/inspect', 'saveDocument', 'removeDocument'],
    'library-import': ['instance.inspect', 'POST /api/library/import', 'extract', 'compare'],
    vectors: ['LibraryVectorOptions', 'vectors.mode', 'minSimilarity', 'vectors.rerank'],
    queue: ['queue.manage', 'POST /api/queue', 'enqueue', 'queueRetry', 'queueCancel', 'queueResolve'],
    operations: ['studioMetrics', 'POST /api/observability'],
    recovery: ['runPublished', "checkpoint: 'start'", "checkpoint: 'pause'", "checkpoint: 'resume'", "checkpoint: 'status'"],
    schedules: ['scheduler.manage', 'POST /api/schedules', 'scheduleCreate', 'schedulePause', 'scheduleResume', 'scheduleRemove', 'scheduleRun', 'scheduleResolve'],
    webhooks: ['console.receiveWebhook', 'POST /api/webhooks/:tenant/:source'],
    extensions: ['instance.apply', 'pluginInstall', 'pluginUpgrade', 'pluginLock', 'pluginRemove', 'grant'],
    exchange: ['instance.apply', 'saveTemplate', 'installTemplate', 'importTemplate', 'shareTemplate', 'removeTemplate'],
    runs: ['instance.view', 'GET /api/state'],
    publishing: [t('发布管理接口', 'Release management API'), 'POST /api/action', 'rollout', 'promote', 'cancelRollout', 'rollback'],
  }
  const rows = [...applicationPages, ...apiPages.slice(1), ...studioPages].map(row => {
    const [id, zh, en] = row
    const body = source(sourceFor(row, lang))
    const labels = id === 'api'
      ? Object.keys(JSON.parse(body).paths).map(path => 'POST ' + path)
      : [...body.matchAll(/^## ([\w.]+)$/gm)].map(match => match[1])
    const url = home + 'docs/' + id + '/'
    const entries = labels.map(label => [label, label])
    if (commands[id]) {
      const [anchor, ...aliases] = commands[id]
      for (const label of aliases) entries.push([label, anchor])
    }
    if (id === 'composed-app') entries.push(['POST /v1/app', 'createClient'])
    if (id === 'api-keys') entries.push(['POST /api/apps/:id/run', 'instance.runWithApiKey'])
    if (id === 'webhooks') entries.push(['webhookTest', 'console.flushWebhooks'], ['webhookRetry', 'console.flushWebhooks'], ['webhookToggle', 'console.flushWebhooks'])
    if (id === 'exchange') entries.push(['POST /api/templates/offers', 'instance.sharedTemplates'])
    if (!entries.length) return ''
    const links = entries.map(([label, anchor]) =>
      `<a href="${url}#${encodeURIComponent(slug(anchor))}">${esc(label)}</a>`).join('')
    return `<section><a href="${url}">${t(zh,en)} ${icon('next')}</a><div>${links}</div></section>`
  }).join('')
  const title = t('SDK 方法速查', 'SDK method index')
  const hint = t('例如 agent.run 或 /v1/search', 'Try agent.run or /v1/search')
  return `<section class="method-index" aria-labelledby="sdk-method-index">
    <div class="method-heading"><h2 id="sdk-method-index">${title}</h2>
      <a href="${home}docs/api/">${t('HTTP 接口参考', 'HTTP API reference')}${icon('next')}</a>
    </div>
    <div class="directory-search"><label for="method-filter">${icon('search')}<input type="search" id="method-filter" aria-label="${t('筛选方法、类型或路径', 'Filter methods, types or paths')}" placeholder="${hint}" autocomplete="off"></label></div>
    ${rows}
    <p role="status" hidden>${t('没有匹配项。试试 search、plugin 或工具。', 'No matches. Try search, plugin or tools.')}</p>
  </section>`
}
