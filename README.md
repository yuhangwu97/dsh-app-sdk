<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness 的开源企业级 AI Agent SDK"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.7.0"><img src="https://img.shields.io/badge/npm-v0.7.0-0ea5e9?style=flat-square" alt="npm v0.7.0"></a>
  <a href="#三语言能力一览"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/articles/"><img src="https://img.shields.io/badge/Articles-9%20Deep--Dives-f59e0b?style=flat-square" alt="9 Engineering Articles"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><strong>官网</strong></a> ·
  <a href="#项目简介">项目简介</a> ·
  <a href="#核心功能清单">功能清单</a> ·
  <a href="#系统架构">架构总览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#三语言能力一览">多语言 SDK</a> ·
  <a href="#技术深度文章">技术文章</a>
</p>

<a id="项目简介"></a>

## 这是什么？

**DSH App SDK** 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建的开源**企业级 AI Agent 应用开发框架（SDK）**。它把大模型调用、知识检索、多轮记忆、业务 API 工具、工作流编排、前端流式传输和生产可观测收拢进一套轻量、类型安全的开发接口里，帮你直接把 AI 能力嵌入现有业务系统。

### v0.8.0 开发预览 · 智能库存补货

仅在 [main 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/main) 提供，当前稳定版仍为 v0.7.0。用 Node.js 24.9+ 在仓库根目录执行，确保 `restock-agent` 目录尚未创建。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start
npm start -- purchase
npm start -- chat
```

[下载可运行的补货 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)

`npm start` 演示仓管批准后跨仓调拨。`npm start -- purchase` 演示其他仓库无法满足缺口时，核对报价和预算，经采购、财务两级审批后提交采购申请。示例使用模拟数据与审批人，不调用真实企业服务。

[补货流程与恢复](docs/replenishment.md) · [配置连接器](docs/connector-mapping.md) · [生成六类业务智能体](docs/business-templates.md) · [绑定员工身份和权限](docs/office-identity.md) · [审批与待办](docs/inbox.md)

### [v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0) · 一个智能体接入六个业务场景

员工说「我要出差，查一下假期、预算和库存，帮我预留两个转接头」。助手查三个系统，再把预留申请交给仓管。批准后库存从 12 件变成 10 件，回执为 `RES-001`。拒绝后库存仍为 12 件。

在 Node.js 24.9+ 中生成一个新项目。示例自带模拟网关和脚本模型，无需密钥。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.7.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
```

也可[下载办公智能体 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256)），解压进入 `dsh-office` 后运行最后两条命令。ZIP 跟随网站更新，固定 v0.7.0 请使用上面的命令。

| 业务场景 | 可查询 | 由另一位用户审批后执行 |
| --- | --- | --- |
| 人事 | 员工信息、假期余额 | 请假 |
| 财务 | 可用预算、报销单 | 提交报销 |
| 库存 | 仓库可用量 | 预留、跨仓调拨 |
| 采购 | 采购单 | 申请采购 |
| 销售 | 销售订单 | 申请退货 |
| 工单 | 工单状态 | 指派处理人 |

**智能体全家桶** · v0.7.0 新增 `office` 预设和 `business` 配置。调用一次 `createApp`，从 8 个查询和 7 个写操作里选出需要的能力。宿主提供身份、授权和审批策略，可连接统一网关，也可分别适配 HR、ERP、WMS。按需复用已有的[知识与记忆](docs/app-presets.md)、[扩展和 MCP](docs/app-extensions.md)、[长任务](docs/app-worker.md)、[React / Vue 聊天组件](docs/chat-ui.md)及[本地调试器](docs/dev-tools.md)。

[办公智能体接入指南](docs/business.md) · [应用入口](examples/templates/office.mjs) · [三部门审批](examples/business/office.mjs) · [售后调度](examples/business/fulfillment.mjs)

### [v0.6.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.6.0) · 在原会话完成一笔订单退款

顾客说「帮我申请退款」，助手追问订单号，展示订单卡片并收集原因。主管审批后，顾客在原消息看到退款金额和回执。刷新可继续办理，响应丢失时可以核对原单。

[在线实操指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/refund/) · [服务端](examples/refund/server.mjs) · [React 页面](examples/refund/page.mjs) · [会话契约](docs/conversations.openapi.json)

在 [v0.7.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) 根目录使用 Node.js 24.9+，依次运行 `npm ci --ignore-scripts`、`npm run build:core`、`node examples/refund/server.mjs`，打开 [本地示例](http://127.0.0.1:4321/)。全程使用模拟订单和脚本模型，无需密钥。

| 新能力 | 开发者入口 |
| --- | --- |
| 同一预设挂载扩展、存储、任务和会话 | [createApp](docs/refund.md#createapp)、`app.handler`、`app.close()` |
| 工具主动追问、动态表单和附件引用 | `ctx.ask`、`conversations.prepare`、[uploadFile](docs/chat-ui.md) |
| 会话列表和刷新恢复 | [client.conversations](docs/refund.md#clientconversations)、`DshChat` 的 `persist` |
| 主管审批、拒绝和原单回执 | [review](docs/tool-approval.md)、[tasks.readResult](docs/task-client.md) |
| 生成 React / Vue 订单卡片、列表和确认表单 | [dsh-app add openapi --ui](docs/openapi-tools.md) |

用 `node examples/refund/server.mjs --lost-reply` 重启示例，为 A41 申请退款，模拟退款已入账、响应丢失。主管点击「核对原单」后，顾客在原会话看到回执 `RET-A41-1`。

### 安装 v0.7.0

服务端安装 [完整 SDK](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.7.0)。已有网关的前端项目只需 [独立客户端](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0)。已使用 `@yuhangwu97/dsh-app-sdk/client` 的项目可以保留原导入。

```sh
# Node.js 24.9+ 服务端
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.7.0
```

```sh
# 独立前端项目
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.7.0/yuhangwu97-dsh-app-client-0.7.0.tgz
```

| 接入目标 | 最短路径 |
| --- | --- |
| 已有网关，只装前端 | [接入独立客户端](https://yuhangwu97.github.io/dsh-app-sdk/docs/light-client/)，零运行时依赖，保留 `/client` 与 `/vercel` |
| 让助手读政策 | [八种应用预设](docs/app-presets.md)支持本地 Markdown、指定 Skill 和可选会话记忆 |
| 连接订单 API | [OpenAPI 向导](docs/openapi-tools.md#openapi-接入向导)生成只读工具、字段映射和类型声明，加 `--ui` 同时生成组件 |
| 刷新后继续查看任务 | [任务客户端](docs/task-client.md)按原号恢复，React 与 Vue 可使用 `useDshTask` |
| 将工具结果放到页面 | [业务卡片](docs/chat-ui.md#业务卡片)用本地组件渲染服务端授权字段 |

在 [v0.7.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) 根目录使用 Node.js 24.9+。下面的示例使用本地合成数据，不需要模型密钥。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/presets/orders.mjs
node dist/cli.js add openapi examples/openapi-wizard/orders.json --list
node examples/task-ui/server.mjs
```

### 从 v0.6.0 升级

`office` 和 `business` 均按需启用。原有同步 `createApp` 调用和 HTTP v1 接口保持不变，只有指定 `preset` 时才需要 `await`。原有 [v0.5.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.5.0) 任务与卡片接口可继续使用。[Go 模块沿用 v0.4.0，Python 从 v0.7.0 源码安装](docs/distribution.md#中文说明)。

要在刷新后恢复对话，请在预设应用中配置 `conversations`，在 `DshChat` 中传入稳定的 `thread` 并开启 `persist`。涉及业务数据时，服务端须提供 `conversations.authorize` 复验访问权限。示例默认使用内存，跨进程恢复需使用共享持久化存储。

用 [`loadExtensions`](https://yuhangwu97.github.io/dsh-app-sdk/docs/app-extensions/) 一次接入 Skill、已安装的插件和 MCP 工具，在 [React 或 Vue](https://yuhangwu97.github.io/dsh-app-sdk/docs/chat-ui/) 挂载聊天组件，用[本地调试器](https://yuhangwu97.github.io/dsh-app-sdk/docs/dev-tools/) 查看每一步的事件和用量。上线前可以[限制上下文、对比评测结果](https://yuhangwu97.github.io/dsh-app-sdk/docs/app-production/)，按需开启[长任务自动调度与恢复](https://yuhangwu97.github.io/dsh-app-sdk/docs/app-worker/)。

自动调度默认关闭。想先看效果，按[快速开始](#快速开始)运行离线示例，无需模型密钥。

### 为什么选择 DSH App SDK？

- **极简组合，写一次多端复用**：一个 `createApp()` 即可按需组合知识库、会话记忆、业务工具、Skills 与插件；同一实例同时支持进程内直调、`app.generate()` Zod 强类型结构化输出、`app.stream()` 细粒度事件流，以及开箱挂载 HTTP/SSE 服务。
- **零胶水对接现有企业生态**：支持从 OpenAPI 3.0/3.1 一键生成业务工具；内置 Markdown / PostgreSQL `pgvector` 混合检索并直连 Dify / RAGFlow；原生复用 **MCP**、**Agent Skills**、**DSH 社区插件**与任意 DeepSeek / OpenAI 兼容 / vLLM / Ollama 模型，前端提供零依赖 `/client` 与 Vercel AI SDK `useChat`（`/vercel`）。
- **多语言接入与离线开发**：**TypeScript、Go 1.22+、Python 3.10+** 均同时支持**进程内直调**与**统一网关**双模式（Go 与 Python 零外部依赖）；内置确定性 `scripted()` 离线引擎，不花 Token 即可在本地和 CI 跑通端到端回归测试。
- **面向生产的编排与工程可靠性**：原生内置 `workflow()`、`dag()` 并行分支、多 Agent `createAgentTeam()`、可断点续跑的持久化审批与回执对账，以及多租户隔离、宿主密钥边界、配额成本核算、审计与 OpenTelemetry / Prometheus 可观测性。
- **按需接入前端**：零前端依赖即可独立嵌入任何后端服务；配套的低代码应用工坊（Studio）与员工知识工作台（Workbench）完全可选。

---

<a id="核心功能清单"></a><a id="核心优势"></a><a id="核心架构边界"></a>

## 核心功能清单

| 模块 | 核心能力 | 关键入口与文档 |
| --- | --- | --- |
| **1. 组合式应用与结构化输出** | • **一次定义，双路径运行**：用 `createApp()` 自由组合知识库、会话记忆、业务工具、Skills/插件与审批，既可进程内 `app.run()` 直调，也可直接挂载 `app.handler` 暴露 `POST /v1/app` HTTP/SSE<br>• **Zod 强类型结构化输出**：`app.generate()` 直接输出经 Zod 严格校验的业务对象 `data` 与来源引用，格式不符直接报错，绝不自动重放工具<br>• **细粒度实时事件流**：`app.stream()` / `streamText` 统一推送 `knowledge.search`、`tool.start`、`tool.result`、`text.delta`、`citation`、`approval.required`、`run.finish`；默认等校验通过后交付文本，纯公开生成可显式开启 `publicText: true`<br>• **单操作极简模式**：仍保留 `mode: 'run' \| 'lookup' \| 'ask' \| 'chat'` 四种窄面模式，其余 HTTP 路径默认返回 `404` | [`@yuhangwu97/dsh-app-sdk/app`](docs/composed-app.md)<br>[组合式应用](docs/composed-app.md) · [单操作模式](docs/app.md) · [流式事件](docs/runtime-events.md) |
| **2. 业务工具与 OpenAPI 自动生成** | • **受权业务工具**：`tool()` 声明有界 Zod 输入/输出 Schema、宿主侧 `authorize()` 与 64KB 输出上限<br>• **OpenAPI 3.0/3.1 一键生成工具**：`openapi()` 从本机 OpenAPI 文档自动生成只读 `GET` 工具与受审 `POST` 写工具，强制字段白名单投影、宿主注入短期凭据、拒收重定向与非回环 HTTP | [`@yuhangwu97/dsh-app-sdk/connectors`](docs/openapi-tools.md)<br>[OpenAPI 工具](docs/openapi-tools.md) · [连接器](docs/connectors.md) |
| **3. 人工审批与持久化回执对账** | • **工具级人工审批**：在 `tool({ approval, readReceipt })` 或 `openapi({ writes })` 声明审批门禁后，模型发起写操作自动中断生成并返回 `runId`，由同租户另一获权审批人通过 `app.resume()` 决定 `approve` / `reject` / `reconcile`<br>• **防重复写入的持久化编排**：基于原子 CAS 检查点（支持内存与 PostgreSQL）与确定性 `Idempotency-Key`，下游超时或丢响应时通过 `readReceipt` 核对权威回执，绝不盲目重发<br>• **多步工作流与多 Agent**：内置 `workflow()`、`dag()` 并行/条件分支、`createAgentTeam()` 与 `durableWorkflow()` | [`@yuhangwu97/dsh-app-sdk/orchestration`](docs/tool-approval.md)<br>[工具级审批](docs/tool-approval.md) · [持久化工作流](docs/durable.md) |
| **4. 企业知识库与多租户隔离** | • **数据库级行级隔离**：PostgreSQL `FORCE RLS` 按 `read` / `ingest` / `workflow` 分权强制租户隔离，支持汉字二元分词 + `pgvector` RRF 混合检索与断点续传增量同步<br>• **开箱即用与外部 RAG**：支持内联 Markdown 内存检索，也可直接挂载 Dify / RAGFlow 现有知识库<br>• **强制引用与全量复核**：带引用问答在输出前全量复核模型见过的全部段落权限与版本，权限撤销或证据不足自动拒答（`INSUFFICIENT_EVIDENCE`） | [`@yuhangwu97/dsh-app-sdk/knowledge`](docs/rag.md)<br>[PostgreSQL 适配器](docs/postgres.md#接入指南) · [增量同步](docs/sync.md) |
| **5. 零信任安全、治理与可观测** | • **零信任隔离边界**：真实 LLM API Key 与业务凭据仅留在宿主；通过 `127.0.0.1` 临时回环代理隔离零凭据 DSH 子进程<br>• **企业级治理**：无缓存 RFC 7662 OIDC 自省、多租户并发限流与配额、部门/应用/员工预算控制、防篡改 HMAC 审计日志<br>• **零依赖生产可观测**：原生提供 `/healthz` `/readyz` `/metrics`、OpenTelemetry Trace 导出、Prometheus 指标与六项生产验收套件 | [`@yuhangwu97/dsh-app-sdk/governance`](docs/observability.md)<br>[安全模型](SECURITY.md) · [可观测性](docs/observability.md) · [审计日志](docs/audit.md) |
| **6. 多语言、前端传输与生态复用** | • **浏览器与 Vercel AI SDK**：零依赖 `/client`（Fetch/SSE + `ClientError`）与 `/vercel`（`createDshTransport` 结构兼容 `ai@7` `useChat`，零 React/`ai` 依赖）<br>• **Go 和 Python 标准库客户端**：Go 1.22+ 与 Python 3.10+ 均为纯标准库零外部依赖，均同时支持**进程内直调**（含完成原因拦截与本地 DSH 回环桥）与**多租户网关客户端**<br>• **全生态插件复用**：原生接入 MCP、Agent Skills、DSH 社区插件（含隔离信任安装与批量兼容性验收）及任意 OpenAI 兼容 / DeepSeek / vLLM / Ollama 模型 | [`/client` · `/vercel`](docs/app.md#browser-and-ui-transport) · [Go](clients/go/README.md) · [Python](clients/python/README.md)<br>[MCP](docs/mcp.md) · [Skills](docs/skills.md) · [DSH 插件](docs/community.md#中文说明) |

---

<a id="系统架构"></a><a id="architecture"></a>

## 架构总览

<p align="center"><a href="docs/architecture.md"><img src="docs/assets/overview-architecture.svg" width="100%" alt="DSH App SDK 系统架构总览：多语言 SDK、受信任宿主运行时与企业资产层"></a></p>

- **接入层（多语言 SDK & 前端传输）**：TypeScript、Go、Python 均支持进程内直调，也可与浏览器 `/client`、`/vercel` 及 OpenAPI 3.1 客户端一起通过 `/v1/*` HTTP/SSE 接入同一多租户网关；调用方仅持业务会话、零模型密钥。
- **核心层（受信任宿主运行时与多租户网关）**：集中托管 OIDC/TOCTOU 鉴权、配额预算与 HMAC 审计，运行 `createApp` / 组合式应用 / 工具级审批 / DAG 编排，并通过 `127.0.0.1` 临时回环代理隔离零凭据 DSH 子进程。
- **资产层（企业现有生态）**：统一接入 PostgreSQL `FORCE RLS` + `pgvector`、Dify / RAGFlow 知识库，DeepSeek / OpenAI 兼容 / vLLM / Ollama 模型，以及 OpenAPI 业务服务、MCP、Skills 与 DSH 插件。

> 深入阅读[架构设计与 5 项 ADR](docs/architecture.md)（含[零信任安全边界图](docs/assets/security-boundary.svg)、[5 层严格单向依赖图](docs/assets/layers-architecture.svg)与 CI 门禁 `npm run check:layers`）。

---

<a id="快速开始"></a><a id="10-秒看懂代码"></a>

## 快速开始

环境要求 **Node.js 24.9+**（离线归档与 SHA-256 见[分发说明](docs/distribution.md#中文说明)，按层子路径导入见[架构设计](docs/architecture.md)）：

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.7.0
npx --no-install dsh-app dev
```

打开终端输出的本机地址，点击「运行应用」，查看订单示例的检索、工具调用和引用。示例使用脚本模型，按 Ctrl+C 退出。下面的集成代码需要宿主提供鉴权函数、会话、模型和查单工具。

### 1. 组合式应用：知识 + 记忆 + 业务工具 + 结构化输出（`/app`）

定义一次 `createApp()`，同时获得进程内 `app.run()`、强类型 `app.generate()`、事件流 `app.stream()` 与 HTTP/SSE 处理器 `app.handler`（完整用法见[组合式应用文档](docs/composed-app.md)）：

```ts
import { createServer } from 'node:http'
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = createApp({
  tenant: 'shop',
  authenticate, // 宿主会话校验 -> { tenant, user } | null
  model,        // 宿主托管 DeepSeek / OpenAI 兼容模型或离线 scripted()
  instructions: '结合订单和售后政策回答，不承诺退款。',
  knowledge: [{ id: 'returns', revision: '7', markdown: '签收后七天内可申请退货。' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: input }),
  tools: [lookupOrder],
})

// 1) 普通问答：返回答案、来源引用、工具回执与用量
const reply = await app.run(session, '订单 A41 还能退货吗？', { thread: 'returns-41' })

// 2) 结构化输出：直接返回经 Zod 严格校验的业务对象 data
const structured = await app.generate({
  session,
  input: '订单 A41 还能退货吗？',
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})
console.log(structured.data.daysLeft, structured.citations)

// 3) 同一实例挂载为 HTTP/SSE 服务（仅暴露 POST /v1/app）
createServer(app.handler).listen(8787, '127.0.0.1')
```

<details>
<summary><strong>示例 A：浏览器实时事件流（<code>/client</code>）与 Vercel AI SDK <code>useChat</code>（<code>/vercel</code>）</strong></summary>

```ts
// 浏览器零依赖事件流客户端（仅携带业务会话 Bearer Token，拒收 Cookie 与重定向）
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
  if (event.type === 'run.error') discardPreviewAndReport(event.code)
}
```

```tsx
// 对接 Vercel AI SDK useChat（单操作模式，结构兼容 ai@7.1.14 ChatTransport<UIMessage>）
import { useChat } from '@ai-sdk/react'
import { createDshTransport } from '@yuhangwu97/dsh-app-sdk/vercel'

const transport = createDshTransport({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
export const useHandbook = () => useChat({ transport })
```

> 详见[流式事件文档](docs/runtime-events.md)与[浏览器接入指南](docs/app.md#browser-and-ui-transport)

</details>

<details>
<summary><strong>示例 B：从 OpenAPI 一键生成带审批的写工具（<code>openapi()</code> + <code>app.resume()</code>）</strong></summary>

```ts
import { createApp, openapi } from '@yuhangwu97/dsh-app-sdk/app'

const tools = await openapi({
  spec: './refunds.json',
  baseURL: 'https://orders.example.com/v1',
  tenant: 'shop',
  include: ['createRefund'],
  fields: { createRefund: ['reference'] },
  authorize: (who, op) => permissions.canUse(who, op),
  headers: (who, op, signal) => vault.businessHeaders(who, op, signal),
  writes: {
    createRefund: {
      authorize: (owner, args) => orders.canRequestRefund(owner, args.order),
      message: (args) => `申请退款 ${args.order}（版本 ${args.revision}）`,
      reviewer: (who, args, review) => orders.canReview(who, args.order, review.owner),
      readReceipt: ({ principal, idempotencyKey, signal }) =>
        orders.lookupReceipt(principal, idempotencyKey, signal),
    },
  },
})

const app = createApp({ tenant: 'shop', authenticate, model, tools, approvals: { name: 'refunds', version: '1', store } })
const proposal = await app.run(session, '申请订单 A41 退款')
if (proposal.status === 'pending_approval') {
  const state = await app.resume(reviewerSession, proposal.runId, { decision: 'approve' })
  if (state.status === 'running') {
    await app.resume(reviewerSession, proposal.runId, { decision: 'reconcile' }) // 丢响应时只查回执，不重发写入
  }
}
```

> 详见[OpenAPI 工具文档](docs/openapi-tools.md)与[工具级审批文档](docs/tool-approval.md)

</details>

<details>
<summary><strong>示例 C：Go 1.22+ 进程内直调（纯标准库，零外部依赖 / 零 Node.js）</strong></summary>

```go
lookupOrder, _ := dshapp.NewTool(dshapp.ToolSpec{
	Name:        "lookup_order",
	Description: "查询当前登录用户的订单退货剩余天数",
	Parameters:  map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}, "required": []string{"id"}, "additionalProperties": false},
	Authorize:   func(_ context.Context, p dshapp.Principal, args map[string]any) (bool, error) { return p.Tenant == "shop" && p.User == "lin" && args["id"] == "A41", nil },
	Execute:     func(_ context.Context, _ dshapp.ToolContext, _ map[string]any) (any, error) { return map[string]any{"days": 4}, nil },
})

agent, _ := dshapp.NewAgent(dshapp.AgentConfig{
	Tools:         []*dshapp.Tool{lookupOrder},
	RequiredTools: []string{"lookup_order"},
	Model:         dshapp.ScriptedModel(dshapp.ScriptToolCall("lookup_order", map[string]any{"id": "A41"}), dshapp.ScriptText("订单 A41 还剩 4 天可退。")),
})

res, _ := agent.Run(ctx, "订单 A41 还能退货吗？", dshapp.Principal{Tenant: "shop", User: "lin"})
fmt.Println(res.Text, res.Receipts) // 订单 A41 还剩 4 天可退。 [lookup_order]
```

> 完整离线示例（含 `MarkdownKnowledge`、`AskKnowledge`、`NewDurableWorkflow`）：[`clients/go/examples/inprocess/main.go`](clients/go/examples/inprocess/main.go) · [Go SDK 文档](clients/go/README.md)

</details>

<details>
<summary><strong>示例 D：Python 3.10+ 进程内直调（纯标准库，零外部依赖，同步 / <code>asyncio</code>）</strong></summary>

```python
from dsh_app_sdk import Principal, ScriptedModel, create_agent, tool

lookup_order = tool(
    name="lookup_order",
    description="查询当前登录用户的订单退货剩余天数",
    input_schema={"type": "object", "properties": {"id": {"type": "string", "minLength": 1}}, "required": ["id"], "additionalProperties": False},
    authorize=lambda who, args: who.tenant == "shop" and who.user == "lin" and args["id"] == "A41",
    execute=lambda args, _ctx: {"days": 4 if args["id"] == "A41" else 0},
)

agent = create_agent(
    tools=[lookup_order],
    required_tools=["lookup_order"],
    model=ScriptedModel({"tool": "lookup_order", "args": {"id": "A41"}}, "订单 A41 还剩 4 天可退。"),
)

res = agent.run("订单 A41 还能退货吗？", Principal(tenant="shop", user="lin"))
print(res.text, res.receipts)  # 订单 A41 还剩 4 天可退。 ['lookup_order']
```

> 完整离线示例（含 `markdown_knowledge`、`ask_knowledge`、`durable_workflow`）：[`clients/python/examples/inprocess.py`](clients/python/examples/inprocess.py) · [Python SDK 文档](clients/python/README.md)

</details>

### 2. CLI 脚手架与离线可运行示例

全部模板默认离线零密钥即可运行（安装第三方插件前请先审核[源码与依赖](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)，更多见[独立快速开始](docs/quickstart.zh-CN.md)）：

```sh
# 脚手架生成独立项目
npx --no-install dsh-app init web my-web                                          # 浏览器流式引用问答（/app + /client）
npx --no-install dsh-app init returns my-returns                                  # 人工审批 + 丢响应回执对账
npx --no-install dsh-app init support service-desk                                # 业务查单客服模板（lookup 模式）

# 隔离信任安装并调用 DSH 社区插件
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

> 仓库内可直接离线运行的进阶示例：`node examples/composed.mjs --structured`、`node examples/composed.mjs --browser`、`node examples/openapi-approval.mjs lost-reply`、`node examples/tool-approval.mjs lost-reply`、`node examples/stream.mjs`。

### 3. 从业务接入到本地调试

安装 npm 包后，在可信的本地模块中默认导出 `{ app, session }`，执行 `npx --no-install dsh-app dev ./debug.mjs` 即可[调试自己的应用](docs/dev-tools.md)。运行仓库示例时，在 [v0.7.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) 根目录依次执行 `npm ci --ignore-scripts` 和 `npm run build`。

| 目标 | 最短接入方式 | 示例 |
| --- | --- | --- |
| 复用 DSH 扩展 | [loadExtensions](docs/app-extensions.md) 一次声明 Skill、插件和工具，展开给 `createApp` | [退货 Skill 与 MCP 订单查询](examples/app-extensions.mjs) |
| 嵌入对话 | [/client](docs/chat-ui.md) 传入 React 或 Vue，使用 `DshChat` 或 `useDshChat` | [两套页面共用同一服务](examples/chat-ui/server.mjs) |
| 控制上下文、移交长任务、比较评测结果 | [context、createAppTasks、evaluateApp](docs/app-production.md) | [离线任务和版本比较](examples/app-production.mjs) |
| 接入已有后端 | [TypeScript、Go 和 Python 共用 HTTP v1 契约](docs/client-compatibility.md#中文说明) | [跨语言示例服务](examples/app-server.mjs) |
| 后台执行和故障恢复 | [createAppTasks + scheduler](docs/app-worker.md) 按租约领取，结果未知时查原单 | [双进程恢复示例](examples/app-worker.mjs) |
| 评估上线能力 | [持续压测](docs/app-load.md) 和 [真实模型验证](docs/app-live.md) | [吞吐与延迟](docs/app-load-results.json) · [模型结果](docs/app-live-results.json) |

跨进程恢复要用共享持久化存储，宿主按 `deliveryId` 去重交付。写入结果未知时先查原单，只有显式声明只读的任务才允许自动重试执行。表中报告记录本机压测和本机 Qwen 模型验证，生产容量需在目标部署单独测量。

---

<a id="三语言能力一览"></a><a id="three-language-sdk"></a>

## 多语言 SDK 与前端传输一览

**TypeScript、Go、Python** 均同时支持**进程内直调**与**多租户 HTTP/SSE 网关**双模式，并配合零依赖前端传输层与 OpenAPI 3.1 契约（完整矩阵见[客户端兼容性](docs/client-compatibility.md)）：

| 语言 / 运行时 | 进程内模式 | HTTP 网关 / 传输模式 | 文档与示例 |
| --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | `createApp`（组合 / 单操作）· `generate` · `stream` · `openapi` · `tool({ approval })` · `askKnowledge` · `dag()` · `durableWorkflow` | `POST /v1/app` · 多租户 `/v1/*` HTTP/SSE 宿主 · `/healthz` `/readyz` `/metrics` · OTel | [组合式应用](docs/composed-app.md) · [OpenAPI 工具](docs/openapi-tools.md) · [Node.js 指南](docs/node-api.zh-CN.md) |
| **浏览器 / React / Vue** | 不适用（零模型密钥前端） | `/client`（`createClient` 事件流与 `ClientError`）· [`createReactChat` / `createVueChat`](docs/chat-ui.md) · `/vercel`（`createDshTransport` 对接 `useChat`） | [浏览器与 Vercel 接入](docs/app.md#browser-and-ui-transport) · [网页模板](examples/templates/web.html) |
| **Go 1.22+** | `NewTool` · `NewAgent` · `AskKnowledge` · `NewDurableWorkflow` · `StartDSHBridge` | 标准库 `Client` · `RunApp` · `AskQuestion` · 6 大接口 · `Workflow` / `Parallel` · SSE · `AsSyncConflict` | [Go SDK](clients/go/README.md) · [进程内示例](clients/go/examples/inprocess/main.go) · [单问题问答](clients/go/examples/ask/main.go) |
| **Python 3.10+** | `tool` · `create_agent` · `ask_knowledge` · `durable_workflow` · `DSHBridgeServer`（同步/异步） | `Client` / `AsyncDshClient` · `run_app` · `ask_question` · 6 大接口 · `AsyncWorkflow` · `SyncConflictError` | [Python SDK](clients/python/README.md) · [进程内示例](clients/python/examples/inprocess.py) · [单问题问答](clients/python/examples/ask.py) |
| **其他语言（HTTP）** | 不适用（网关契约） | [OpenAPI 3.1](docs/openapi.json) · [组合应用契约](docs/composed.openapi.json) · `reportPartial` | [HTTP 协议](docs/http.md#中文说明) · [兼容矩阵](docs/client-compatibility.md) |

---

<a id="技术深度文章"></a><a id="engineering-deep-dives"></a>

## 技术深度文章

官网已上线 **9 篇源码级中英双语工程实践**（[浏览全部 9 篇文章 →](https://yuhangwu97.github.io/dsh-app-sdk/articles/)）：

| 主题 | 精选深度文章 | 核心议题 |
| --- | --- | --- |
| **运行时安全** | [零信任 Agent 运行时：宿主-子进程回环桥接与工具清单防注入](https://yuhangwu97.github.io/dsh-app-sdk/articles/zero-trust-runtime/) | 隔离临时目录、双 UUID 回环桥、`checkToolInventory` 校验、有界嵌套 Schema |
| **访问控制** | [防中途撤权（TOCTOU）：从 OAuth 自省到检索重排后的多点复核](https://yuhangwu97.github.io/dsh-app-sdk/articles/toctou-revocation/) | 无缓存 RFC 7662 自省、多点 `checkSession`/`checkAccess`、引用全量重载 |
| **存储与隔离** | [PostgreSQL FORCE RLS 与混合检索：数据库层多租户隔离实战](https://yuhangwu97.github.io/dsh-app-sdk/articles/postgres-rls/) | `FORCE RLS` 分权角色、汉字二元分词、`pgvector` RRF 混合检索与规模边界 |
| **持久化与对账** | [拒绝盲目重试：持久化审批流与下游回执对账设计](https://yuhangwu97.github.io/dsh-app-sdk/articles/durable-receipts/) | SHA-256 计划摘要、CAS 认领、确定性幂等键、`reconcileOnError` 回执对账 |
| **架构治理** | [如何治理 100+ 文件的 TypeScript SDK：5 层单向架构与零依赖 CI 门禁](https://yuhangwu97.github.io/dsh-app-sdk/articles/five-layer-architecture/) | 拆解 9 文件运行时循环依赖的 5 种模式、`check:layers` 锁死 0 违规 |
| **多语言与可观测** | [进程内直调与统一网关并进：TypeScript / Go / Python 对等契约与零依赖 OTel](https://yuhangwu97.github.io/dsh-app-sdk/articles/multi-language-observability/) | Go/Python 零依赖进程内运行时、统一网关 SSE/409 回执、无 PII OTel/Prometheus |

---

<a id="可选配套应用"></a>

## 可选配套应用

SDK 本身零前端依赖；若团队需要现成的低代码管理台或可二开员工工作台，可按需启用，或直接下载一体化 [dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)）：

| 配套应用 | 定位与适用场景 | 启动与文档 |
| --- | --- | --- |
| **企业应用工坊（Studio · `apps/console`）** | 管理员低代码画布编排、应用市场、知识检索、任务队列、调度、Webhook 与 OIDC/API Key 管理台 | `npm run studio` · [应用工坊文档](docs/studio.zh-CN.md) · [Docker 部署](docs/studio-deploy.zh-CN.md) |
| **企业知识工作台（Workbench · `apps/enterprise-web`）** | 基于 React 18 + DSH AppFrame 的轻量可二开员工检索/问答前端模板 | `npx --no-install dsh-app init enterprise my-service` · [工作台指南](examples/templates/enterprise.md) |

<a id="深入文档导航"></a>

---

[组合式应用](docs/composed-app.md) · [业务接入（/app）](docs/app.md) · [OpenAPI 工具](docs/openapi-tools.md) · [工具级审批](docs/tool-approval.md) · [流式事件](docs/runtime-events.md) · [中文开发指南](README.zh-CN.md) · [架构设计](docs/architecture.md) · [原生 DSH 客户端](docs/dsh.md#native-client) · [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) · [反馈问题](https://github.com/yuhangwu97/dsh-app-sdk/issues)
