// Each section owns a reading order, icon and stable fragment on the docs home.
export const apiPages = [
  ['reference', '接口与方法总览', 'API overview'],
  ['agent-api', 'Agent 与业务工具', 'Agents & tools'],
  ['knowledge-api', '知识库方法', 'Knowledge methods'],
  ['plugin-api', '插件方法', 'Plugin methods'],
  ['gateway-api', '租户网关方法', 'Gateway methods'],
  ['api', 'HTTP 接口与错误码', 'HTTP API & errors', 'docs/openapi.json'],
]

// These guides originally shipped in Chinese. Keep their existing GitHub links stable.
export const applicationPages = [
  ['business', '人事、财务与库存', 'HR, finance and inventory'],
  ['replenishment', '智能库存补货', 'Inventory replenishment'],
  ['business-templates', '六类业务模板', 'Business templates'],
  ['connector-mapping', '配置业务连接器', 'Map business connectors'],
  ['office-identity', '员工身份与授权', 'Employee identity and access'],
  ['inbox', '审批与待办', 'Approval inbox'],
  ['refund', '订单退款全流程', 'End-to-end refund'],
  ['app-presets', '从应用预设开始', 'Start with a preset'],
  ['light-client', '独立轻量客户端', 'Standalone browser client'],
  ['composed-app', '组合应用与结构化输出', 'Composition & structured output'],
  ['openapi-tools', '从 OpenAPI 生成工具', 'Generate tools from OpenAPI'],
  ['runtime-events', '流式响应与事件', 'Streaming & events'],
  ['tool-approval', '工具审批与回执恢复', 'Tool approval & reconciliation'],
  ['app-extensions', '统一加载 DSH 扩展', 'Load DSH extensions'],
  ['chat-ui', 'React 与 Vue 聊天组件', 'React and Vue chat'],
  ['dev-tools', '本地调试器', 'Local debugger'],
  ['app-production', '上下文、长任务与评测', 'Context, tasks and evaluations'],
  ['task-client', '前端任务恢复与取消', 'Resume tasks from the browser'],
  ['app-worker', '自动调度与异常恢复', 'Scheduling and recovery'],
  ['app-load', '组合应用压测', 'Application load measurements'],
  ['app-live', '真实模型验证', 'Live model validation'],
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
  [
    ['0.14.0 核心扩展与协议', '0.14.0 Extensions & Protocols'],
    [
      ['middleware', '工具与模型中间件', 'Tool and model middleware'],
      ['definitions', '定义与注册表', 'Definitions and registry'],
      ['eval', 'Eval 与基准测试', 'Eval and benchmarks'],
      ['a2a-mcp-server', 'A2A 与 MCP 服务端模式', 'A2A and MCP server modes'],
      ['openai-compatible', 'OpenAI 兼容端点与可恢复 SSE', 'OpenAI-compatible endpoints and recoverable SSE'],
      ['context-engineering', '上下文工程', 'Context engineering'],
      ['memory-depth', '记忆深度', 'Memory depth'],
      ['connectors-breadth', '连接器广度', 'Connectors breadth'],
      ['knowledge-depth', '知识深度', 'Knowledge depth'],
      ['saga', '持久化 Saga', 'Durable sagas'],
      ['tool-execution', '并行与流式工具执行', 'Parallel and streaming tool execution'],
      ['ui-sdk', '客户端/UI SDK', 'Client/UI SDK'],
      ['plugin-skill-sdk', '插件与 Skill SDK', 'Plugin and Skill SDK'],
      ['trace-observability', '轨迹可观测性', 'Trace observability'],
      ['edge-serverless', 'Edge/Serverless 处理器', 'Edge/serverless handlers'],
    ],
    'doc',
  ],
  [
    ['写护栏、模板与治理', 'Guardrails, Templates & Governance'],
    [
      ['erp-integration-30min', '30 分钟接入 ERP', 'Connect your ERP in 30 minutes'],
      ['unreleased', '0.14.0 特性明细与验证边界', '0.14.0 feature notes & boundaries'],
      ['audit-report-sample', '审计报告样例', 'Audit report sample'],
      ['design-partners', '设计伙伴计划', 'Design partner program'],
      ['template-convergence', '模板收敛', 'Template convergence'],
      ['write-guardrail-kernel', '写护栏内核规范', 'Write guardrail kernel'],
      ['mcp-approval-proxy', 'MCP 审批代理原型', 'MCP approval proxy'],
      ['guardrails-package', '护栏包（独立包）', 'Guardrails package'],
      ['size-budget', '安装体积预算', 'Install size budget'],
      ['write-safe-conformance', 'Write-Safe 一致性自检', 'Write-Safe conformance'],
      ['compliance', '合规映射', 'Compliance mapping'],
      ['threat-model', '威胁模型', 'Threat model'],
      ['security-review', '外部安全审查', 'External security review'],
      ['migration-0.12-to-0.13', '从 0.12 迁移到 0.13', 'Migrating 0.12 to 0.13'],
      ['open-core', '开放核心与许可边界', 'Open-core boundary'],
      ['design-partner-outreach', '设计伙伴外联工具包', 'Design partner outreach'],
    ],
    'refresh',
  ],
  [['应用 SDK', 'Application SDK'], applicationPages, 'order'],
  [['企业应用', 'Enterprise apps'], appPages, 'user'],
  [['自动化与运行监控', 'Automation & monitoring'], automationPages, 'activity'],
  [['企业管理与部署', 'Administration & deployment'], adminPages, 'lock'],
  [['API 参考', 'API reference'], apiPages, 'boxes'],
  [
    ['开发与接入', 'Build an application'],
    [
      ['service', '把检索接入业务后端', 'Add search to a backend'],
      ['node-api', 'TypeScript / Node.js', 'TypeScript / Node.js'],
      ['errors', '错误处理', 'Errors'],
      ['testing', '离线测试', 'Testing'],
      ['studio-package', 'Studio 包与导入', 'Studio package & imports'],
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
      ['app', '单操作应用与客户端', 'Single-operation apps & clients'],
      ['http', 'HTTP 与流式响应', 'HTTP & streaming'],
      ['go', 'Go', 'Go', 'clients/go/README.md'],
      ['python', 'Python', 'Python', 'clients/python/README.md'],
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
      ['capabilities', '能力层（web、通知与插件接入）', 'Capability layer (web, notify, plugins)'],
      ['community', '社区插件接入', 'Community plugins'],
      ['plugin-catalog', '内置插件', 'Bundled plugins'],
      ['plugin-compatibility', '兼容性测试', 'Compatibility'],
      ['plugin-development', '创建插件', 'Build a plugin'],
      ['plugin-kit', '插件测试与 CI', 'Plugin testing & CI'],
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
    readTime: ['6 分钟', '6 min read'],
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
    readTime: ['5 分钟', '5 min read'],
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
    readTime: ['6 分钟', '6 min read'],
  },
  {
    id: 'zero-trust-runtime',
    topic: ['运行时安全', 'Runtime security'],
    title: [
      '零信任 Agent 运行时：宿主-子进程回环桥接与工具清单防注入',
      'Zero-Trust Agent Runtime: Host-Child Loopback Bridge & Tool Inventory Enforcement',
    ],
    blurb: [
      '拆解隔离临时目录、双 UUID 回环桥、checkToolInventory 校验、有界嵌套 Schema 与冷启动权衡。',
      'Inside isolated temp workspaces, dual-UUID loopback bridges, checkToolInventory, bounded schemas and cold-start trade-offs.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
  {
    id: 'toctou-revocation',
    topic: ['访问控制', 'Access control'],
    title: [
      '防中途撤权（TOCTOU）：从 OAuth 自省到检索重排后的多点复核',
      'Defending Against Mid-Flight Revocation (TOCTOU): From OAuth Introspection to Citation Reload',
    ],
    blurb: [
      '追踪无缓存 RFC 7662 自省、多点 checkSession/checkAccess、全量引用重载与不可复制 reload Getter。',
      'Trace uncached RFC 7662 introspection, multi-point checkSession/checkAccess, full citation reload and non-copyable reload getters.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
  {
    id: 'postgres-rls',
    topic: ['存储与隔离', 'Storage & isolation'],
    title: [
      'PostgreSQL FORCE RLS 与混合检索：数据库层多租户隔离实战',
      'PostgreSQL FORCE RLS & Hybrid Retrieval: Database-Enforced Multi-Tenant Isolation',
    ],
    blurb: [
      '剖析 FORCE RLS、角色绑定、事务咨询锁、汉字二元分词、pgvector RRF 混合检索及十万段规模实测边界。',
      'Inside FORCE RLS, role bindings, advisory locks, Han bigrams, pgvector RRF hybrid search and 100k-passage scaling limits.',
    ],
    readTime: ['10 分钟', '10 min read'],
  },
  {
    id: 'durable-receipts',
    topic: ['持久化与对账', 'Durability & reconciliation'],
    title: [
      '拒绝盲目重试：持久化审批流与下游回执对账设计',
      'Never Blindly Retry Side Effects: Durable Approvals & Downstream Receipt Reconciliation',
    ],
    blurb: [
      '拆解计划摘要、CAS 认领、确定性幂等键、reconcileOnError 显式对账与批量同步部分冲突回执。',
      'Plan digests, CAS claims, deterministic idempotency keys, explicit receipt reconciliation and partial sync conflict receipts.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
  {
    id: 'five-layer-architecture',
    topic: ['架构治理', 'Architecture'],
    title: [
      '如何治理 100+ 文件的 TypeScript SDK：5 层单向架构与零依赖 CI 门禁',
      'Taming a 100+ File TypeScript SDK: 5-Layer Architecture & Zero-Dep CI Gate',
    ],
    blurb: [
      '复盘拆解 9 文件运行时环与双向耦合的五个模式，以及零依赖静态守卫如何锁死 119 文件 0 违规。',
      'Five surgical patterns that broke a 9-file runtime SCC and how a zero-dep CI guard locks 119 modules at zero cycles.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
  {
    id: 'multi-language-observability',
    topic: ['多语言与可观测', 'Polyglot & observability'],
    title: [
      '进程内直调与统一网关并进：TypeScript / Go / Python 对等契约与零依赖 OTel',
      'In-Process & Gateway Parity: TypeScript / Go / Python + OpenAPI 3.1 & Zero-Dep OTel',
    ],
    blurb: [
      '对比 Go/Python 零依赖进程内运行时与统一网关，剖析 SSE 终态错误、409 部分回执与无 PII 的 OTel/Prometheus。',
      'Compare pure-stdlib Go/Python in-process runtimes and the shared gateway: SSE errors, 409 partial receipts and PII-free OTel/Prometheus.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
  {
    id: 'write-guardrail-kernel',
    topic: ['独立写护栏', 'Write Guardrails'],
    title: [
      'Framework-Agnostic 写护栏内核：argsHash 防串改、CAS 回执与 14 项 Write-Safe 验证',
      'Framework-Agnostic Write Guardrail Kernel: argsHash Binding, CAS Receipts & 14 Write-Safe Checks',
    ],
    blurb: [
      '拆解独立写护栏包：Fail-Closed 工具分类、同键不同参拦截、丢失回包显式对账、MCP SSRF 代理与 14 项一致性测试。',
      'Inside @yuhangwu97/dsh-app-guardrails: fail-closed classification, argsHash mismatch blocking, CAS claims, MCP SSRF proxy & 14 checks.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
  {
    id: 'middleware-and-tool-execution',
    topic: ['中间件与并发执行', 'Middleware & Execution'],
    title: [
      '写入默认禁重试：wrapTool 安全边界、有界并行流式调度与 approvalScope 隔离',
      'No Implicit Write Retries: wrapTool Defaults, Bounded Parallel Streaming & approvalScope Isolation',
    ],
    blurb: [
      '解析为什么写入工具默认屏蔽 retry/cache，以及 executeTools/streamTools 如何守住并发上限、事件脱敏与审批防绕过。',
      'Why wrapTool keeps retry and cache inactive on writes, and how executeTools/streamTools enforce bounded concurrency, redacted events & approvalScope.',
    ],
    readTime: ['7 分钟', '7 min read'],
  },
  {
    id: 'edge-and-trace-observability',
    topic: ['边缘与 Trace 回放', 'Edge & Trace Replay'],
    title: [
      '零 Node 依赖 Edge 网关与离线 Trace 时间旅行：traceAt、Diff 比对与 Fail-Closed 成本归因',
      'Zero-Node-Builtin Edge Gateway & Offline Trace Replay: traceAt, Diffs & Fail-Closed Cost Attribution',
    ],
    blurb: [
      '深入纯 Web Fetch Edge 处理器、不重跑模型的 traceAt 时间线重建、结构化回归对比与缺失单价返回 null 的成本归因。',
      'Pure Web Fetch edge handler, offline recorded-state traceAt replay, span regression diffs, and fail-closed null-preserving cost attribution.',
    ],
    readTime: ['8 分钟', '8 min read'],
  },
]
const localizedDocs = new Set([
  ...apiPages.map(([id]) => id),
  ...studioPages.map(([id]) => id),
  'quickstart', 'workspace', 'service', 'node-api', 'enterprise-guide',
  'community', 'workflow', 'checkpoint', 'plugin-compatibility', 'ecosystem',
  'errors', 'testing', 'plugin-kit', 'studio-package', 'agent-guide', 'capabilities',
  'erp-integration-30min', 'open-core', 'size-budget',
])
export function sourceFor([id, , , src], lang) {
  if (src) return src
  if (applicationPages.some(([key]) => key === id))
    return 'docs/' + id + (lang === 'en' ? '.en' : '') + '.md'
  return 'docs/' + id + (lang === 'zh' && localizedDocs.has(id) ? '.zh-CN' : '') + '.md'
}

export const homeExamples = (t) => [
  {
    id: 'approval',
    doc: 'tool-approval',
    hint: t('大额写入挂起审批，断线查询回执对账', 'Suspend large writes for review; reconcile lost replies'),
    link: t('工具审批指南', 'Approval guide'),
    code: `import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const refund = tool({
  name: 'refund',
  input: z.object({ id: z.string(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && ownsOrder(who.user, id),
  approval: {
    required: ({ amountCents }) => amountCents > 5000,
    reviewer: (who, _in, review) => who.user !== review.owner.user,
    idempotencyKey: ({ id }) => \`refund:\${id}\`,
    reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
  },
  execute: (input, { idempotencyKey }) => refundApi.apply(input, idempotencyKey),
})

const app = await createApp({ tenant: 'shop', authenticate, model: 'deepseek', tools: [refund], approvals })`,
  },
  {
    id: 'guardrails',
    doc: 'guardrails-package',
    hint: t('独立包，不依赖 DSH，适配 Vercel AI SDK / LangGraph / MCP', 'Standalone kernel — zero DSH dep, works with AI SDK / LangGraph / MCP'),
    link: t('护栏包文档', 'Guardrails guide'),
    code: `import { createGuardrailKernel } from '@yuhangwu97/dsh-app-guardrails'

const kernel = createGuardrailKernel({
  tools: {
    create_po: {
      authorize: (who) => who.tenant === 'erp',
      idempotencyKey: ({ quoteId }) => quoteId,
      reconcile: ({ key }) => erpReceipts.get(key) ?? null,
      execute: (input, { key }) => erp.createPO(input, key),
    },
  },
})

const step = await kernel.authorize({ tenant: 'erp', user: 'alice' }, 'create_po', { quoteId: 'Q-9' })`,
  },
  {
    id: 'agent',
    doc: 'agent-api',
    hint: t('宿主模式支持 Node.js 22+，测试可用 scripted() 离线替代', 'Host mode works on Node.js 22+; use scripted() offline in tests'),
    link: t('Agent API', 'Agent API'),
    code: `import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

const lookup = tool({
  name: 'lookup_order',
  input: z.object({ id: z.string() }),
  output: z.object({ status: z.string() }),
  authorize: (who) => who.tenant === 'local',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  instructions: '${t('只根据订单回执回答用户问题。', 'Answer using verified order records only.')}',
  tools: [lookup],
  model: 'deepseek',
})

const reply = await agent.run('${t('订单 A41 发货了吗？', 'Has order A41 shipped?')}')`,
  },
]

export const sdkLanguages = [
  ['node-api', 'TypeScript', 'Node.js 22+ host (24.22.3+/26.13.1+ DSH) · In-Process + Gateway'],
  ['go', 'Go', 'Go 1.22+ · In-Process + Gateway'],
  ['python', 'Python', 'Python 3.10+ · In-Process + Gateway'],
  ['api', 'HTTP', 'OpenAPI 3.1 · Gateway'],
]
