// Each section owns a reading order, icon and stable fragment on the docs home.
export const apiPages = [
  ['reference', '接口与方法总览', 'API overview'],
  ['agent-api', 'Agent 与业务工具', 'Agents & tools'],
  ['knowledge-api', '知识库方法', 'Knowledge methods'],
  ['plugin-api', '插件方法', 'Plugin methods'],
  ['gateway-api', '租户网关方法', 'Gateway methods'],
  ['api', 'HTTP 接口与错误码', 'HTTP API & errors', 'docs/openapi.json'],
]

const appPages = [
  ['studio', '应用市场与 Agent 编排', 'App market and Agent studio'],
  ['flow-controls', '工作流控制与复核', 'Workflow controls and review'],
  ['library', '企业知识库与检索调试', 'Enterprise knowledge library'],
  ['library-import', '文件导入与增量更新', 'File import and incremental updates'],
  ['vectors', '向量与混合检索', 'Vector and hybrid retrieval'],
  ['connector-market', '企业连接器市场', 'Enterprise connector market'],
  ['extensions', '插件安装与版本锁定', 'Plugin installs and version locks'],
  ['exchange', '私有市场与模板分发', 'Private market and template sharing'],
  ['publishing', '灰度发布与版本回滚', 'Rollouts and rollback'],
]

const automationPages = [
  ['schedules', '应用定时任务', 'Scheduled applications'],
  ['webhooks', 'Webhook 集成', 'Signed webhooks'],
  ['queue', '任务队列与死信处理', 'Task queue and dead letters'],
  ['recovery', '工作流断点恢复', 'Workflow recovery'],
  ['operations', '可观测性中心', 'Operations dashboard'],
  ['runs', '多 Agent 协作与运行回放', 'Agent teams and run history'],
]

const adminPages = [
  ['sso', '企业单点登录（OIDC）', 'Enterprise SSO with OIDC'],
  ['api-keys', '应用 API Key 管理', 'Application API keys'],
  ['model-gateway', '企业模型网关', 'Enterprise model gateway'],
  ['model-center', '模型路由与成本管理', 'Model routing and cost'],
  ['onboarding', '企业开户与组织接入', 'Enterprise onboarding'],
  ['studio-deploy', 'Docker 部署与生产配置', 'Docker and production setup'],
]

export const studioPages = [...appPages, ...automationPages, ...adminPages]

export const groups = [
  [
    ['入门与安装', 'Start here'],
    [
      ['quickstart', '快速开始', 'Quickstart'],
      ['workspace', '定制企业工作空间', 'Customize the workspace'],
      ['distribution', '安装与版本管理', 'Install & distribute'],
      ['architecture', 'SDK 分层与设计', 'Architecture'],
    ],
    'rocket',
  ],
  [['企业应用', 'Enterprise apps'], appPages, 'user'],
  [['自动化与运行监控', 'Automation & monitoring'], automationPages, 'activity'],
  [['企业管理与部署', 'Administration & deployment'], adminPages, 'lock'],
  [['API 参考', 'API reference'], apiPages, 'boxes'],
  [
    ['开发与接入', 'Build an application'],
    [
      ['service', '把检索接入业务后端', 'Add search to a backend'],
      ['node-api', 'TypeScript / Node.js', 'TypeScript / Node.js'],
      ['integrations', '接入现有系统', 'Connect a service'],
      ['connectors','业务连接器','Business connectors'],
      ['live-evaluation', '模型接入与验证', 'Model evaluation'],
      ['console', '企业管理控制台', 'Enterprise console'],
      ['pilots','行业试点','Industry pilots'],
    ],
    'terminal',
  ],
  [
    ['网关与客户端', 'Gateway & clients'],
    [
      ['http', 'HTTP 与流式响应', 'HTTP & streaming'],
      ['go', 'Go', 'Go', 'clients/go/README.md'],
      ['python', 'Python', 'Python', 'clients/python/README.md'],
      ['java', 'Java / Spring Boot', 'Java / Spring Boot', 'clients/java/README.md'],
      ['client-compatibility', '客户端兼容性', 'Client compatibility'],
    ],
    'source',
  ],
  [
    ['知识库与检索', 'Knowledge & retrieval'],
    [
      ['documents', '导入本地资料', 'Document import'],
      ['rag', 'Dify 与 RAGFlow', 'Dify & RAGFlow'],
      ['sync', '增量同步', 'Incremental sync'],
      ['retrieval', '检索与评测', 'Retrieval quality'],
      ['governance','制度版本与知识治理','Knowledge governance'],
      ['answer-validation', '答案与业务规则校验', 'Answer validation'],
      ['postgres', 'PostgreSQL 存储', 'PostgreSQL'],
      ['knowledge-scale', '关键词索引与规模测试', 'Keyword indexing'],
    ],
    'book',
  ],
  [
    ['插件与工具', 'Plugins & tools'],
    [
      ['ecosystem', '复用 DSH 生态方案', 'DSH ecosystem patterns'],
      ['community', '社区插件接入', 'Community plugins'],
      ['plugin-catalog', '内置插件', 'Bundled plugins'],
      ['plugin-compatibility', '兼容性测试', 'Compatibility'],
      ['plugin-development', '创建插件', 'Build a plugin'],
      ['dsh', 'DSH 原生运行时', 'Native DSH'],
      ['skills', 'Agent Skills', 'Agent Skills'],
      ['mcp', 'MCP 工具', 'MCP tools'],
    ],
    'plug',
  ],
  [
    ['会话与工作流', 'Sessions & workflows'],
    [
      ['memory', '会话记忆', 'Memory'],
      ['workflow', '只读工作流', 'Read-only flows'],
      ['dag', '并行任务与依赖', 'Parallel steps'],
      ['checkpoint', '审批检查点', 'Approval checkpoints'],
      ['durable', '持久化与恢复', 'Durable workflows'],
      ['agent-team', '多 Agent 协作', 'Agent teams'],
    ],
    'workflow',
  ],
  [
    ['身份与治理', 'Access & governance'],
    [
      ['tenant-gateway', '租户网关', 'Tenant gateway'],
      ['enterprise-identity', '企业身份与操作授权', 'OAuth and directory access'],
      ['organization','组织与数据权限','Organization policy'],
      ['audit','审计与业务回执','Audit journal'],
      ['budget','预算与模型路由','Budgets and routing'],
      ['quota', '配额控制', 'Quotas'],
      ['model-usage', '用量与追踪', 'Usage & traces'],
    ],
    'shield',
  ],
  [
    ['部署与运维', 'Deployment & operations'],
    [
      ['enterprise', '部署与隔离', 'Deployment'],
      ['observability', '健康检查与可观测性', 'Probes and monitoring'],
      ['isolation-check', '容器与插件隔离测试', 'Worker isolation'],
      ['production-reliability', '容灾与持续压测', 'Recovery and load'],
      ['production-checks', '负载与恢复实测', 'Load and recovery'],
    ],
    'layers',
  ],
  [
    ['试点与验收', 'Pilot & verification'],
    [
      ['enterprise-guide', '企业接入与验收', 'Enterprise pilot guide'],
      ['verification','企业验收工具','Enterprise verification'],
      ['production', '六项生产验收', 'Production checks'],
      ['production-access', '员工与知识库验收', 'Directory and knowledge checks'],
      ['production-billing', '供应商账单核对', 'Provider reconciliation'],
    ],
    'check',
  ],
]
export const articles = [
  {
    id: 'plugins',
    topic: ['插件机制', 'Plugin runtime'],
    title: ['从搜索到调用，DSH 插件如何接入业务系统', 'From a search result to a DSH tool call'],
    blurb: [
      '追踪一次单位换算，看 SDK 怎样锁定版本、发现工具并核对执行回执。',
      'Follow a unit conversion through version pinning, tool discovery and execution receipts.',
    ],
  },
  {
    id: 'rag',
    topic: ['知识检索', 'Knowledge retrieval'],
    title: [
      '复用 Dify 与 RAGFlow，如何让答案跟上权限变化',
      'Reusing Dify and RAGFlow when access changes',
    ],
    blurb: [
      '从一次退货咨询出发，追踪文档授权、内容版本和答案引用。',
      'Trace document access, revisions and citations through a returns inquiry.',
    ],
  },
  {
    id: 'workflows',
    topic: ['工作流', 'Workflows'],
    title: [
      '从并行查询到人工审批，怎样让工作流安全恢复',
      'From parallel queries to resumable approvals',
    ],
    blurb: [
      '用售后和审批示例区分可重试的查询、需要确认的操作和重启后的恢复。',
      'Learn where to retry a read, request approval and resume after a restart.',
    ],
  },
]
const localizedDocs = new Set([
  ...apiPages.map(([id]) => id),
  ...studioPages.map(([id]) => id),
  'quickstart', 'workspace', 'service', 'node-api', 'enterprise-guide',
  'community', 'workflow', 'checkpoint', 'plugin-compatibility', 'ecosystem',
])
export function sourceFor([id, , , src], lang) {
  if (src) return src
  return 'docs/' + id + (lang === 'zh' && localizedDocs.has(id) ? '.zh-CN' : '') + '.md'
}

// Both examples use the published GitHub preview API, independent of main-only exports.
export const homeExamples = (t) => [
  {
    id: 'agent',
    doc: 'live-evaluation',
    hint: t('需配置服务端密钥，调用可能计费', 'Server key required. API charges may apply.'),
    link: t('模型配置', 'Model setup'),
    code: `import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({
  model: { apiKey: process.env.DEEPSEEK_API_KEY },
})

const reply = await agent.run(
  '${t('退货期 7 天，已签收 3 天。帮我起草客服回复。', 'Draft a reply. Returns close 7 days after delivery.')}',
  { tenant: 'shop', user: 'lin' },
)

console.log(reply.text)`,
  },
  {
    id: 'plugin',
    doc: 'community',
    hint: t('先审核并安装 dsh-calc-tool@0.1.0', 'Review and install dsh-calc-tool@0.1.0 first.'),
    link: t('插件安装', 'Plugin setup'),
    code: `import {
  loadPlugins, callPluginTool,
} from '@yuhangwu97/dsh-app-sdk'

const plugins = await loadPlugins('./plugins.json')
const result = await callPluginTool(plugins, 'calc', {
  expression: '15 + 27 * sqrt(9)',
})

console.log(result.text)
// 15 + 27 * sqrt(9) = 96`,
  },
]

export const sdkLanguages = [
  ['node-api', 'TypeScript', 'Node.js 24.9+'],
  ['go', 'Go', 'Go 1.22+'],
  ['python', 'Python', 'Python 3.10+'],
  ['java', 'Java', 'Java 17 / Spring Boot'],
  ['api', 'HTTP', 'OpenAPI 3.1'],
]
