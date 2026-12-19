import { apiPages, applicationPages, groups, studioPages, sourceFor } from './content.mjs'

export function docsNav({ home, t, icon }, pageId = '') {
  const active = id => id === pageId ? ' class="active" aria-current="page"' : ''
  const name = t('文档目录', 'Browse documentation')
  const sections = groups.map(([label, rows, symbol], index) => {
    const open = pageId ? rows.some(([id]) => id === pageId) : index === 0
    const links = rows.map(([id, zh, en]) =>
      `<a href="${home}docs/${id}/"${active(id)}>${t(zh, en)}</a>`).join('')
    return `<details${open ? ' open' : ''}><summary>${icon(symbol)}${t(...label)}${icon('next')}</summary>${links}</details>`
  }).join('')
  return `<button type="button" class="doc-toggle" aria-controls="docnav" aria-expanded="false">${icon('menu')}${name}${icon('down')}</button>
    <aside class="docnav" id="docnav"><nav aria-label="${name}">
      <a href="${home}docs/"${active('')}>${icon('book')}${t('文档首页', 'Documentation home')}</a>
      ${sections}
    </nav></aside>`
}

export function docsHome(c) {
  const { home, base, t, icon, version, npm } = c
  const url = id => home + 'docs/' + id + '/'
  const links = groups.flatMap(([, rows]) => rows)
  const title = id => t(...links.find(([key]) => key === id).slice(1, 3))
  const tasks = [
    ['replenishment', '', '智能补货与两级审批', 'Replenish stock with review'],
    ['business', '', '接入办公智能体', 'Connect an office agent'],
    ['refund', '', '完成一笔订单退款', 'Complete a refund'],
    ['refund', 'clientconversations', '恢复原会话', 'Restore a conversation'],
    ['chat-ui', t('会话恢复与动态表单', 'persistent-chat-and-follow-up-forms'), '收集表单和附件', 'Collect forms and files'],
    ['openapi-tools', t('生成-react-和-vue-业务界面', 'generate-react-and-vue-views'), '生成 React / Vue 组件', 'Generate React / Vue components'],
    ['task-client', 'followapproval', '跟踪审批回执', 'Follow approval receipts'],
    ['app-presets', 'createapp', '选择应用预设', 'Choose a preset'],
    ['light-client', '', '安装轻量客户端', 'Install the browser client'],
    ['openapi-tools', t('openapi-接入向导', 'openapi-setup-wizard'), '运行 OpenAPI 向导', 'Run the OpenAPI wizard'],
    ['task-client', 'usedshtask', '刷新后继续查看任务', 'Restore a task after reload'],
    ['chat-ui', t('业务卡片', 'business-cards'), '展示业务卡片', 'Render business cards'],
    ['dev-tools', 'dsh-app-dev', '本地调试', 'Debug locally'],
    ['composed-app', 'createapp', '组合知识、记忆与工具', 'Compose an app'],
    ['composed-app', 'appgenerate', '获取结构化输出', 'Generate typed data'],
    ['openapi-tools', 'openapi', '接入 OpenAPI', 'Connect OpenAPI'],
    ['runtime-events', 'appstream', '接收流式事件', 'Stream events'],
    ['tool-approval', 'appresume', '审批与恢复', 'Review and resume'],
    ['app-extensions', 'loadextensions', '加载 DSH 扩展', 'Load DSH extensions'],
    ['chat-ui', 'dshchat', '嵌入 React / Vue', 'Embed React / Vue'],
    ['app-worker', 'createapptasks', '调度与恢复长任务', 'Schedule and recover tasks'],
    ['app-production', 'evaluateapp', '对比评测', 'Compare evaluations'],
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
  const card = ([symbol, zh, en, intro, introEn, ids]) =>
    `<section class="route-card"><div class="route-title">${icon(symbol)}<h3>${t(zh, en)}</h3></div>
    <p>${t(intro, introEn)}</p><ol>${ids.map((id,i) => `<li><a href="${url(id)}"><span>0${i + 1}</span>${title(id)}${icon('next')}</a></li>`).join('')}</ol></section>`
  const languages = [['reference',t('SDK 方法速查','SDK methods')],['node-api','TypeScript'],['go','Go'],['python','Python'],['http','HTTP / SSE'],['api','HTTP API']]
  return `<main class="docs wrap docs-home" id="main">
  ${docsNav(c)}
  <div class="docs-content">
    <div class="docs-title"><h1>${t('开发文档', 'Documentation')}</h1>
      <a href="#directory">${t('全部 ' + links.length + ' 篇文档', 'All ' + links.length + ' guides')}${icon('down')}</a>
    </div>
    <section class="start-panel">
      <div>
        <span class="start-label">${icon('rocket')}${t('首次使用', 'QUICKSTART')} · Node.js 24.9+</span>
        <h2>${t('发布第一个企业应用', 'Publish your first app')}</h2>
        <p>${t('在画布上把工单分给不同的 Agent，发布后用员工身份提交申请。无需模型密钥。', 'Route a ticket on the canvas, publish the workflow and submit it as an employee. No model key required.')}</p>
        <div class="buttons"><a class="btn primary" href="${url('studio')}">${t('跟着教程启动', 'Start the tutorial')} ${icon('arrow')}</a>
        <a class="btn" href="${base}downloads/dsh-workspace.zip">${icon('download')} ${t('下载项目', 'Download')} ZIP</a></div>
        <a class="customize" href="${url('quickstart')}">${t('安装 npm 包，运行本地订单助手', 'Install with npm and run the order assistant')} ${icon('next')}</a>
      </div>
      <a href="${url('publishing')}" class="start-image"><img src="${base}assets/docs/studio-canvas.png" width="1440" height="1000" alt="${t('从自由画布到发布中心', 'From canvas to release center')}"></a>
    </section>
    <div class="doc-release">${icon('layers')}<span>${t('核心 SDK', 'Core SDK')} <strong>@yuhangwu97/dsh-app-sdk@${npm.version}</strong> ${npm.published ? t('已发布至 npm。', 'is live on npm. ') : t('从 GitHub Release 安装。', 'is on GitHub Releases. ')}${t('浏览器生成的模板仍使用', 'Browser-generated templates still use')} ${version}${t('。', '.')}</span> <a href="${url('distribution')}">${t('版本与校验', 'Versions & checksums')}${icon('next')}</a></div>
    <section class="doc-languages">
      <h2>${t('用 TypeScript 构建应用', 'Build with TypeScript')}</h2>
      <p>${npm.clientVersion
        ? t(`已有网关的前端项目只需从 ${npm.clientPublished ? 'npm' : 'GitHub Release'} 安装 @yuhangwu97/dsh-app-client@${npm.clientVersion}。开发服务端应用请使用核心 SDK。`,
            `For an existing gateway, install just @yuhangwu97/dsh-app-client@${npm.clientVersion} from ${npm.clientPublished ? 'npm' : 'GitHub Releases'}. Use the core SDK to build the server.`)
        : t('请按各指南标注的版本选择 npm 包、源码或官网滚动包。', 'Check the guide for the supported npm version, source or rolling download.')}</p>
      <nav>${tasks.map(([id, anchor, zh, en]) => `<a href="${url(id)}${anchor ? '#' + encodeURIComponent(anchor) : ''}">${t(zh, en)} ${icon('arrow')}</a>`).join('')}</nav>
    </section>
    <h2>${t('按任务阅读', 'Choose a task')}</h2>
    <div class="task-routes">${paths.map(card).join('')}</div>
    <div class="doc-languages"><h2>${t('开发参考', 'Developer reference')}</h2>
      <nav>${languages.map(([id,label]) => `<a href="${url(id)}">${label} ${icon('arrow')}</a>`).join('')}</nav>
    </div>
    <section class="doc-index" id="directory">
      <h2>${t('全部文档', 'All guides')}</h2>
      ${groups.map(([name,rows,symbol]) => `<div id="group-${symbol}"><h3>${icon(symbol)} ${t(...name)}</h3><nav>${rows.map(([id,zh,en])=>`<a href="${url(id)}">${t(zh,en)}</a>`).join('')}</nav></div>`).join('')}
    </section>
  </div></main>`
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
  const hint = t('查找方法、类型或路径，例如 agent.run、/v1/search', 'Find a method, type or path, e.g. agent.run')
  return `<section class="method-index">
    <div><label for="method-filter">${icon('search')}<input type="search" id="method-filter" aria-label="${hint}" placeholder="${hint}"></label>
    <small>main</small></div>
    ${rows}
    <p role="status" hidden>${t('没有匹配项。试试 search、plugin 或工具。', 'No matches. Try search, plugin or tools.')}</p>
  </section>`
}
