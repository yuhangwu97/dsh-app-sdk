// A pair of labels, followed by the reference pages in reading order.
export const groups = [
  [
    ['开始使用', 'Get started'],
    [
      ['quickstart', '快速开始', 'Quickstart'],
      ['enterprise-guide', '企业接入与验收', 'Enterprise pilot guide'],
      ['console', '企业管理控制台', 'Enterprise console'],
      ['production', '六项生产验收', 'Production checks'],
      ['production-access', '员工与知识库验收', 'Directory and knowledge checks'],
      ['production-billing', '供应商账单核对', 'Provider reconciliation'],
      ['production-reliability', '容灾与持续压测', 'Recovery and load'],
      ['verification','企业验收工具','Enterprise verification'],
      ['pilots','行业试点','Industry pilots'],
      ['connectors','业务连接器','Business connectors'],
      ['integrations', '接入现有系统', 'Connect a service'],
      ['distribution', '安装与版本管理', 'Install & distribute'],
      ['live-evaluation', '模型接入与验证', 'Model evaluation'],
    ],
  ],
  [
    ['开发语言', 'SDKs'],
    [
      ['node-api', 'TypeScript / Node.js', 'TypeScript / Node.js'],
      ['go', 'Go', 'Go', 'clients/go/README.md'],
      ['python', 'Python', 'Python', 'clients/python/README.md'],
      ['java', 'Java / Spring Boot', 'Java / Spring Boot', 'clients/java/README.md'],
      ['http', 'HTTP 与流式响应', 'HTTP & streaming'],
      ['client-compatibility', '客户端兼容性', 'Client compatibility'],
      ['api', '接口参考', 'API reference', 'docs/openapi.json'],
    ],
  ],
  [
    ['知识库', 'Knowledge'],
    [
      ['governance','制度版本与知识治理','Knowledge governance'],
      ['rag', 'Dify 与 RAGFlow', 'Dify & RAGFlow'],
      ['documents', '导入本地资料', 'Document import'],
      ['sync', '增量同步', 'Incremental sync'],
      ['answer-validation', '答案与业务规则校验', 'Answer validation'],
      ['retrieval', '检索与评测', 'Retrieval quality'],
      ['postgres', 'PostgreSQL 存储', 'PostgreSQL'],
      ['knowledge-scale', '关键词索引与规模测试', 'Keyword indexing'],
    ],
  ],
  [
    ['工具与插件', 'Tools & extensions'],
    [
      ['community', '社区插件接入', 'Community plugins'],
      ['dsh', 'DSH 原生运行时', 'Native DSH'],
      ['plugin-catalog', '内置插件', 'Bundled plugins'],
      ['plugin-compatibility', '兼容性测试', 'Compatibility'],
      ['plugin-development', '创建插件', 'Build a plugin'],
      ['skills', 'Agent Skills', 'Agent Skills'],
      ['mcp', 'MCP 工具', 'MCP tools'],
    ],
  ],
  [
    ['工作流与协作', 'Orchestration'],
    [
      ['agent-team', '多 Agent 协作', 'Agent teams'],
      ['memory', '会话记忆', 'Memory'],
      ['workflow', '只读工作流', 'Read-only flows'],
      ['dag', '并行任务与依赖', 'Parallel steps'],
      ['checkpoint', '审批检查点', 'Approval checkpoints'],
      ['durable', '持久化与恢复', 'Durable workflows'],
    ],
  ],
  [
    ['企业部署', 'Operations'],
    [
      ['organization','组织与数据权限','Organization policy'],
      ['audit','审计与业务回执','Audit journal'],
      ['budget','预算与模型路由','Budgets and routing'],
      ['tenant-gateway', '租户网关', 'Tenant gateway'],
      ['enterprise-identity', '企业身份与操作授权', 'OAuth and directory access'],
      ['enterprise', '部署与隔离', 'Deployment'],
      ['isolation-check', '容器与插件隔离测试', 'Worker isolation'],
      ['production-checks', '负载与恢复实测', 'Load and recovery'],
      ['quota', '配额控制', 'Quotas'],
      ['model-usage', '用量与追踪', 'Usage & traces'],
    ],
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
export function sourceFor([id, , , src], lang) {
  if (src) return src
  return (
    'docs/' + id + (lang === 'zh' && ['quickstart', 'node-api', 'enterprise-guide'].includes(id) ? '.zh-CN' : '') + '.md'
  )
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
