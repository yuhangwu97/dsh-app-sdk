export const catalog = {
  playground: {
    title: ['在线演练', 'Playground'],
    summary: ['模拟政策查询繁忙，查看工作流如何只重试这一步。', 'See how a busy policy lookup retries without repeating the order query.'],
    path: 'preview/',
  },
  connect: {
    title: ['插件示例项目', 'Plugin starter'],
    summary: ['选择计算器插件，核对示例参数，准备下载项目。', 'Choose the calculator plugin and review the sample inputs before download.'],
    path: 'preview/connect/',
  },
  compatibility: {
    title: ['插件兼容性', 'Plugin compatibility'],
    summary: ['打开历史批量报告，核对四个插件的安装、工具发现和调用结果。', 'Review installation, discovery and call results for four recorded checks.'],
    path: 'preview/compatibility/',
  },
  workflow: {
    title: ['工作流编排', 'Workflow builder'],
    summary: ['并行检索退货规则和分流工单，在摘要里核对两步结果。', 'Run policy lookup and routing in parallel, then inspect the combined ticket.'],
    path: 'preview/workflow/',
  },
  templates: {
    title: ['企业应用模板', 'App templates'],
    summary: ['查看智能客服如何根据退货期限算出还能申请的天数。', 'See how the support template calculates the days left to request a return.'],
    path: 'preview/templates/',
  },
  pilots: {
    title: ['行业试点与连接器', 'Industry pilots'],
    summary: ['用一笔 350 元的住宿费，了解报销上限如何影响结果。', 'Compare a ¥350 hotel receipt with the reimbursement cap.'],
    path: 'preview/pilots/',
  },
  deploy: {
    title: ['私有化部署', 'Private deployment'],
    summary: ['找到部署包和文件摘要，了解双网关的本机验证步骤。', 'Find the deployment kit and checksum, then review the two-gateway topology.'],
    path: 'preview/deploy/',
  },
  acceptance: {
    title: ['企业验收报告', 'Enterprise checks'],
    summary: ['区分示例中已通过的 8 项和目标环境待验的 6 项。', 'Separate eight sample passes from six checks pending in the target environment.'],
    path: 'preview/acceptance/',
  },
  quality: {
    title: ['知识检索评测', 'Retrieval evaluation'],
    summary: ['模拟误授权，找出一条员工不应看到的检索结果。', 'Simulate an access error and find a result the employee should not see.'],
    path: 'preview/quality/',
  },
  plugins: {
    title: ['插件市场', 'Plugin directory'],
    summary: ['搜索并筛选插件，查看来源、版本和检测记录。', 'Search and filter plugins to inspect sources, versions and check results.'],
    path: 'preview/plugins/',
  },
  knowledge: {
    title: ['知识库验收台', 'Knowledge workbench'],
    summary: ['从未命中的退款问题入手，核对预期文档和实际检索结果。', 'Inspect a missed refund question in the Chinese workbench with English captions.'],
    path: 'preview/knowledge/',
  },
  docs: {
    title: ['开发文档', 'Documentation'],
    summary: ['按标题或主题筛选文档分组，打开所需指南。', 'Filter the documentation index by title or topic and open a guide.'],
    path: 'docs/',
  },
  reference: {
    title: ['SDK 方法速查', 'SDK method index'],
    summary: ['按方法名或路径筛选 SDK 方法，跳到对应说明。', 'Filter SDK methods by name or path and jump to the matching reference.'],
    path: 'docs/reference/',
  },
  openapi: {
    title: ['HTTP 接口参考', 'HTTP API reference'],
    summary: ['以检索接口为例，核对鉴权方式和返回的段落信息。', 'Review authentication and the passage details returned by the search endpoint.'],
    path: 'docs/api/',
  },
  articles: {
    title: ['技术文章', 'Engineering notes'],
    summary: ['从主题和摘要中找到工作流并行查询与审批的案例。', 'Find the article on parallel queries and resumable approvals.'],
    path: 'articles/',
  },
  batch: {
    title: ['批量检测', 'Batch checks'],
    summary: ['检查四个固定样例，设置并发数，下载本地检测项目。', 'Review four samples and set concurrency before downloading the local project.'],
    path: 'preview/compatibility/#batch',
  },
  search: {
    title: ['站内搜索', 'Site search'],
    summary: ['输入 workflow，用方向键选中结果，按回车打开。', 'Search for workflow, choose a result with the arrow keys and press Enter.'],
    path: 'docs/',
  },
}

// Guides without a close match use the documentation index.
const guideTopics = {
  quickstart: 'playground',
  refund: 'templates',
  'tool-approval': 'workflow',
  'dev-tools': 'playground',
  'app-production': 'acceptance',
  'live-evaluation': 'quality',
  'knowledge-scale': 'quality',
  'answer-validation': 'quality',
  vectors: 'quality',
  'openapi-tools': 'openapi',
  'agent-team': 'workflow',
  business: 'pilots',
  replenishment: 'pilots',
  'business-templates': 'templates',
  'connector-mapping': 'pilots',
  'app-presets': 'templates',
  'runtime-events': 'openapi',
  'app-extensions': 'reference',
  studio: 'workflow',
  'flow-controls': 'workflow',
  library: 'knowledge',
  'library-import': 'knowledge',
  extensions: 'compatibility',
  schedules: 'search',
  queue: 'search',
  recovery: 'search',
  runs: 'search',
  'studio-deploy': 'deploy',
  reference: 'reference',
  'agent-api': 'reference',
  'knowledge-api': 'reference',
  'plugin-api': 'reference',
  'gateway-api': 'reference',
  api: 'openapi',
  'node-api': 'reference',
  connectors: 'pilots',
  pilots: 'pilots',
  http: 'openapi',
  'client-compatibility': 'reference',
  documents: 'knowledge',
  sync: 'knowledge',
  retrieval: 'quality',
  governance: 'knowledge',
  postgres: 'deploy',
  ecosystem: 'plugins',
  community: 'plugins',
  'plugin-catalog': 'plugins',
  'plugin-compatibility': 'compatibility',
  'plugin-development': 'connect',
  workflow: 'workflow',
  dag: 'workflow',
  checkpoint: 'search',
  durable: 'search',
  'tenant-gateway': 'reference',
  enterprise: 'deploy',
  'production-checks': 'acceptance',
  'enterprise-guide': 'acceptance',
  verification: 'acceptance',
  production: 'acceptance',
  'production-access': 'acceptance',
}

export function topicFor(path = '') {
  const [url, fragment] = path.split('#', 2)
  const [section, id] = url.split('?', 1)[0].split('/')
  if (section === 'preview') {
    if (id === 'compatibility' && (fragment === 'batch' || fragment === 'batch-results')) return 'batch'
    if (Object.hasOwn(catalog, id) && catalog[id].path === `preview/${id}/`) return id
    return 'playground'
  }
  if (section === 'docs') return Object.hasOwn(guideTopics, id) ? guideTopics[id] : 'docs'
  if (section === 'articles') return 'articles'
}
