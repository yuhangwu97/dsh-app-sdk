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

export const heroMetrics = [
  {
    value: '5 Layers · 0 Cycles',
    valueZh: '5 层架构 · 0 循环',
    label: ['L0 契约到 L4 工具链', 'L0 contracts to L4 tooling'],
  },
  {
    value: '398+',
    valueZh: '398+',
    label: ['自动化安全与回归测试', 'Automated security & regression tests'],
  },
  {
    value: '4 Languages · 1 Gateway',
    valueZh: '4 语言 · 1 统一网关',
    label: ['TS · Go · Python · Java', 'TS · Go · Python · Java'],
  },
  {
    value: 'FORCE RLS + TOCTOU',
    valueZh: 'FORCE RLS + TOCTOU',
    label: ['行级隔离与并发权限防护', 'Row-level isolation & mid-flight checks'],
  },
]

export const codeTabs = [
  {
    id: 'ts',
    label: 'TypeScript',
    runtime: 'Node.js 24.9+',
    file: 'order-agent.ts',
    lang: 'ts',
    doc: 'node-api',
    docLabel: ['TypeScript / Node.js 指南', 'TypeScript / Node.js guide'],
    code: `import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

const lookupOrder = tool({
  name: 'lookup_order',
  description: 'Get shipping status for an authorized customer order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string(), deliveredDaysAgo: z.number() }),
  authorize: (principal, args) =>
    principal.tenant === 'shop' && principal.user === 'lin' && args.id === 'A41',
  execute: async () => ({ status: 'delivered', deliveredDaysAgo: 3 }),
})

const agent = createAgent({
  tools: [lookupOrder],
  requiredTools: ['lookup_order'],
  model: { baseUrl: process.env.DSH_APP_BASE_URL, model: 'deepseek-chat' },
})

await agent.ready()
const res = await agent.run('Can I return order A41?', { tenant: 'shop', user: 'lin' })
console.log(res.text, res.receipts) // ['lookup_order']`,
  },
  {
    id: 'go',
    label: 'Go',
    runtime: 'Go 1.22+ · stdlib only',
    file: 'main.go',
    lang: 'go',
    doc: 'go',
    docLabel: ['Go 客户端文档', 'Go client docs'],
    code: `package main

import (
    "context"
    "fmt"
    "log"
    "os"

    dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
    client, err := dshapp.New(os.Getenv("DSH_APP_URL"), os.Getenv("DSH_APP_SESSION"))
    if err != nil {
        log.Fatal(err)
    }
    reply, err := client.Ask(context.Background(), "returns", "How long can I return?",
        func(status string) { fmt.Println("sse:", status) },
    )
    if err != nil {
        log.Fatal(err)
    }
    fmt.Println(reply.Answer, reply.Citations)
}`,
  },
  {
    id: 'python',
    label: 'Python',
    runtime: 'Python 3.10+ · stdlib only',
    file: 'support.py',
    lang: 'python',
    doc: 'python',
    docLabel: ['Python 客户端文档', 'Python client docs'],
    code: `import os
from dsh_app_sdk import Client, ClientError

client = Client(os.environ["DSH_APP_URL"], os.environ["DSH_APP_SESSION"])

try:
    result = client.ask(
        "returns",
        "How long do I have to return order A41?",
        on_status=lambda status: print("sse:", status),
    )
except ClientError as exc:
    print(exc.status, exc.code)
else:
    print(result["answer"])
    print("citations:", result["citations"])`,
  },
  {
    id: 'java',
    label: 'Java',
    runtime: 'Java 17+ · Spring Boot Starter',
    file: 'ReturnsService.java',
    lang: 'java',
    doc: 'java',
    docLabel: ['Java / Spring Boot 文档', 'Java / Spring Boot docs'],
    code: `import io.github.yuhangwu97.dshapp.DshClient;
import io.github.yuhangwu97.dshapp.DshGateway;
import org.springframework.stereotype.Service;

@Service
public record ReturnsService(DshGateway gateway) {
    public DshClient.Answer checkPolicy(String sessionToken) {
        return gateway
            .session(sessionToken)
            .ask("returns", "How long can I return an order?");
    }
}`,
  },
]

export const bentoFeatures = [
  {
    id: 'isolation',
    span: 'wide',
    icon: 'shield',
    kicker: ['凭据隔离', 'ZERO-TRUST ISOLATION'],
    title: ['宿主-子进程凭据隔离', 'Host-Child Credential Isolation'],
    desc: [
      '模型密钥、数据库密码和业务会话始终停留在宿主网关内。子工作进程与第三方插件无法读取密钥，只能接收经 Zod Schema 校验的最小输入。',
      'Model keys, DB credentials, and user sessions stay locked inside the host gateway. Child workers and plugins never see secrets—only schema-validated inputs.',
    ],
    pills: ['Host-owned secrets', 'Schema I/O boundary', 'Tenant-scoped pools'],
    doc: 'isolation-check',
    docLabel: ['查看容器与插件隔离测试', 'Worker isolation tests'],
  },
  {
    id: 'revocation',
    span: 'wide',
    icon: 'lock',
    kicker: ['实时权限与引用', 'MID-FLIGHT SECURITY'],
    title: ['运行中权限吊销与引用核验', 'Mid-Flight Revocation & Citation Checks'],
    desc: [
      '每次检索和生成都按当前读者身份与文档修订号重新校验。权限一旦撤销立即失效，杜绝 TOCTOU 越权与过期制度幻觉。',
      'Every retrieval and final answer re-verifies reader grants and document revisions at response time—blocking TOCTOU leaks and stale policy hallucinations.',
    ],
    pills: ['FORCE RLS', 'Revision pinning', 'Citation enforcement'],
    doc: 'answer-validation',
    docLabel: ['答案与业务规则校验', 'Answer validation'],
  },
  {
    id: 'approvals',
    span: 'third',
    icon: 'workflow',
    kicker: ['可恢复编排', 'DURABLE WORKFLOWS'],
    title: ['带回执核对的持久化审批', 'Receipt-Reconciled Durable Approvals'],
    desc: [
      '在 PostgreSQL 检查点暂停高风险写操作等待人工确认，进程重启后安全续跑，并通过执行回执对账外部副作用。',
      'Pause high-risk mutations on PostgreSQL checkpoints for human review, resume safely across restarts, and reconcile side effects with receipts.',
    ],
    doc: 'durable',
    docLabel: ['持久化与恢复', 'Durable workflows'],
  },
  {
    id: 'plugins',
    span: 'third',
    icon: 'plug',
    kicker: ['开放生态', 'DROP-IN EXTENSIONS'],
    title: ['即插即用 RAG · MCP · DSH 插件', 'Drop-in RAG, MCP & DSH Plugins'],
    desc: [
      '直接复用 Dify、RAGFlow、MCP 工具、团队 Skills 与锁定 SHA 的 DSH 社区插件，无需重写现有知识库或业务接口。',
      'Plug in existing Dify, RAGFlow, MCP servers, team Skills, and SHA-pinned DSH plugins without rebuilding your knowledge stack.',
    ],
    doc: 'community',
    docLabel: ['社区插件与 MCP 接入', 'Plugins & MCP'],
  },
  {
    id: 'governance',
    span: 'third',
    icon: 'activity',
    kicker: ['生产治理', 'OBSERVABILITY & OPS'],
    title: ['企业治理与六项生产验收', 'Production Governance & Observability'],
    desc: [
      '内置企业管理控制台、租户预算与模型路由、不可篡改审计日志，以及覆盖权限、账单与压测的六项生产上线检查。',
      'Includes an enterprise console, per-tenant budgets and routing, append-only audit journals, and six production acceptance gates.',
    ],
    doc: 'production',
    docLabel: ['六项生产验收', 'Production checks'],
  },
  {
    id: 'architecture',
    span: 'full',
    icon: 'layers',
    kicker: ['架构约束', '5-LAYER CLEAN ARCHITECTURE'],
    title: ['严格五层单向依赖，零循环架构', '5-Layer Clean Architecture · Zero Cycles'],
    desc: [
      '从纯类型契约到 CLI 与控制台，每一层都由自动化边界测试强制守护，确保核心运行时轻量、可审计、可独立测试。',
      'From pure contracts to CLI and console tooling, strict unidirectional boundaries are verified in CI so the core runtime stays auditable and modular.',
    ],
    layers: [
      { id: 'L0', name: ['契约层', 'contracts'], desc: ['类型、错误码、Schema', 'Types, errors, schemas'] },
      { id: 'L1', name: ['核心运行时', 'core'], desc: ['Agent、工具授权、DSH', 'Agent, tool auth, DSH'] },
      { id: 'L2', name: ['知识与编排', 'workflows & rag'], desc: ['DAG、检查点、检索评测', 'DAG, checkpoints, RAG'] },
      { id: 'L3', name: ['企业网关', 'enterprise'], desc: ['多租户、RLS、审计预算', 'Gateway, RLS, audit'] },
      { id: 'L4', name: ['工具与控制台', 'tooling'], desc: ['CLI、控制台、验收套件', 'CLI, console, verify'] },
    ],
    doc: 'enterprise',
    docLabel: ['部署与架构说明', 'Architecture & deployment'],
  },
]

export const previewTools = [
  {
    key: '',
    icon: 'play',
    tag: ['总览', 'Overview'],
    title: ['开发预览与工作流试跑', 'Developer Preview & DAG Runner'],
    desc: [
      '浏览器实跑 SDK dag() 与文本检索，切换 4 种售后与越权场景并查看节点耗时。',
      'Run the SDK dag() and text retrieval live across four support and access-control scenarios.',
    ],
  },
  {
    key: 'connect',
    icon: 'source',
    tag: ['脚手架', 'Starters'],
    title: ['多语言插件示例生成', 'Multi-Language Plugin Starters'],
    desc: [
      '选定 DSH 插件与目标语言，一键下载带自动兼容性校验的 Go / Python / Java / Node.js 项目。',
      'Pick a pinned DSH plugin and download a verified Go, Python, Java, or Node.js starter ZIP.',
    ],
  },
  {
    key: 'workflow',
    icon: 'workflow',
    tag: ['可视化', 'DAG'],
    title: ['可视化工作流编排器', 'Visual Workflow Builder'],
    desc: [
      '拖拽编辑并行 DAG 节点、现场试跑并导出 4 种语言的可执行工程。',
      'Edit parallel DAG nodes, test locally in the browser, and export runnable projects in 4 languages.',
    ],
  },
  {
    key: 'templates',
    icon: 'boxes',
    tag: ['模板', 'Apps'],
    title: ['企业应用模板中心', 'Enterprise App Templates'],
    desc: [
      '在线定制知识助手、智能客服与审批助手的数据与规则，直接打包下载运行。',
      'Customize knowledge, customer support, and approval assistants and download runnable bundles.',
    ],
  },
  {
    key: 'compatibility',
    icon: 'check',
    tag: ['认证', 'Matrix'],
    title: ['插件兼容性认证中心', 'Plugin Compatibility Center'],
    desc: [
      '批量核对插件安装、工具发现与真实调用回执，打开本地 JSON 报告筛查失败项。',
      'Batch-verify plugin install, discovery, and invocation receipts and inspect local reports.',
    ],
  },
  {
    key: 'acceptance',
    icon: 'shield',
    tag: ['验收', 'Checks'],
    title: ['企业验收中心', 'Enterprise Acceptance Hub'],
    desc: [
      '加载本地验收报告，清晰区分合成测试结果与目标生产环境的上线前必检项。',
      'Inspect local verification reports and separate synthetic passes from target-environment gates.',
    ],
  },
  {
    key: 'pilots',
    icon: 'order',
    tag: ['行业', 'Pilots'],
    title: ['行业试点与业务连接器', 'Industry Pilots & Connectors'],
    desc: [
      '覆盖 9 个企业场景，连接飞书、Gitea、OpenAPI 与 PostgreSQL，替换合成数据快速试点。',
      'Nine industry blueprints with Feishu, Gitea, OpenAPI, and PostgreSQL connectors.',
    ],
  },
  {
    key: 'quality',
    icon: 'book',
    tag: ['评测', 'RAG Lab'],
    title: ['知识验收实验室', 'Knowledge Test Lab'],
    desc: [
      '切换用户身份与生效日期，评测知识召回率、制度版本命中与越权拦截。',
      'Switch reader identities and effective dates to test recall, policy revisions, and access denial.',
    ],
  },
  {
    key: 'deploy',
    icon: 'rocket',
    tag: ['私有化', 'Docker'],
    title: ['企业私有化部署包', 'Private Deployment Kit'],
    desc: [
      '下载 Docker Compose 完整私有化部署套件，验证双租户检索、授权与持久化。',
      'Download the Docker Compose deployment kit to verify dual-tenant isolation and persistence.',
    ],
  },
]

