<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness 的开源企业级 AI Agent SDK"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.8.0"><img src="https://img.shields.io/badge/npm-v0.8.0-0ea5e9?style=flat-square" alt="npm v0.8.0"></a>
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
  <a href="#技术深度文章">技术文章</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

<a id="项目简介"></a>

## 这是什么？

**DSH App SDK** 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建的开源**企业级 AI Agent 应用开发框架（SDK）**。它把模型编排、知识检索、多轮会话、六大企业业务连接器、OpenAPI 工具生成、React / Vue 交互组件、多级审批与生产可观测收拢进一套轻量、类型安全的接口里，帮你直接把 AI 智能体嵌入现有业务系统。

### 为什么选择 DSH App SDK？

- **极简组合，一次定义多端复用**：一个 `createApp()` 即可按需组合知识库、会话持久历史、业务域能力（`features` / `preset`）、MCP/Skills/插件与审批；同一实例同时提供进程内直调、Zod 强类型 `generate()`、细粒度 `stream()` 与 HTTP/SSE 服务，并附带 `dsh-app dev` 本地调试器。
- **在浏览器接入业务 API**。在当前源码生成的企业模板运行 `npm run studio`，打开[连接器市场](docs/connector-market.zh-CN.md)。通过[七个业务模板与 HTTP 设计器](docs/http-actions.zh-CN.md)配置多条件筛选、两步联查和审批写入，发布后直接调用 API。也可导入 OpenAPI 或填写路径和脱敏响应，配置单条或列表 GET、分页、字段别名和成员权限。首次部署用 `npm run connectors`。可信范围内的配置可在线发布、停用和回滚。
- **复用业务模板与连接器**。内置人事、财务、库存、采购、销售、工单模板，支持用 `defineConnector` 映射路径与字段，或从 OpenAPI 3.0/3.1 生成工具与 React / Vue 组件。接入方负责绑定员工身份和业务权限，并为写操作接通幂等与回执查询。
- **开箱即用的前后端交互体验**：提供零运行时依赖的独立浏览器客户端（`@yuhangwu97/dsh-app-client`）、React / Vue 聊天组件（`DshChat`）、主动追问与动态表单、业务卡片、审批待办中心（Inbox）、断点任务恢复（`useDshTask`）与 Vercel AI SDK `useChat`（`/vercel`）。
- **多语言接入与离线验证**。TypeScript、Go 1.22+ 和 Python 3.10+ 支持本地 Agent 和组合应用 HTTP 接入，各客户端支持的范围见[多语言 SDK](#三语言能力一览)。内置 `scripted()` 可离线演示应用流程。
- **面向生产的编排与治理底座**：原生提供 `workflow()`、`dag()`、多 Agent `createAgentTeam()`、长任务自动调度与租约恢复、两级人工审批与幂等回执对账，以及多租户隔离、宿主密钥边界、上下文/费用预算、审计与 OpenTelemetry / Prometheus 可观测性。

---

<a id="核心功能清单"></a><a id="核心优势"></a><a id="核心架构边界"></a>

## 核心功能清单

| 模块 | 核心能力 | 关键入口与文档 |
| --- | --- | --- |
| **1. 组合式应用、预设与结构化输出** | • **单入口自由组合**：`createApp()` 按需组合知识库、会话历史、业务工具、`features` 多域能力与审批，同时暴露进程内 `run()`、`generate()`、`stream()` 与 `POST /v1/app` HTTP/SSE<br>• **应用预设与强类型输出**：内置 8 种预设（含 `office` 办公智能体）；`app.generate()` 输出经 Zod 严格校验的业务对象 `data` 与引用<br>• **本地调试与实时事件**：`dsh-app dev` 回环调试器逐步检查检索、工具、引用与用量；`app.stream()` / `streamText` 推送标准事件流 | [`@yuhangwu97/dsh-app-sdk/app`](docs/composed-app.md)<br>[组合式应用](docs/composed-app.md) · [应用预设](docs/app-presets.md) · [本地调试](docs/dev-tools.md) |
| **2. 六大企业业务域与连接器映射** | • **开箱业务智能体（8 查 + 7 写）**：覆盖**人事**（档案/假期/请假）、**财务**（预算/报销）、**库存**（可用量/预留/跨仓调拨）、**采购**（采购单/申请采购）、**销售**（订单/退货）与**工单**（状态/指派）<br>• **适配已有系统**：`defineConnector` 与 `dsh-app add business` 映射现有 HR / ERP / WMS 的路径与字段；支持目录角色与员工身份校验<br>• **OpenAPI 自动化**：`openapi()` 与 `dsh-app add openapi --ui` 从 OpenAPI 3.0/3.1 生成只读 GET、受审 POST 工具及 React / Vue 卡片表单 | [`@yuhangwu97/dsh-app-sdk/connectors`](docs/connector-mapping.md)<br>[办公智能体](docs/business.md) · [连接器映射](docs/connector-mapping.md) · [领域模板](docs/business-templates.md) · [OpenAPI 工具](docs/openapi-tools.md) |
| **3. 多级审批、待办中心与长任务恢复** | • **工具级 & 多级审批**：支持单级/两级审批（如跨仓调拨与采购+财务两级审批）、目录角色核验与 React / Vue 审批待办中心（Inbox）<br>• **丢响应回执对账**：原子 CAS 检查点（内存 / PostgreSQL）+ 确定性 `Idempotency-Key`，超时或响应丢失时按原单查回执（`reconcile`），绝不盲目重复写入<br>• **编排与自动调度**：`workflow()`、`dag()`、`createAgentTeam()`、可选长任务自动调度（租约续期与优雅退出）及 `useDshTask` 页面刷新恢复 | [`@yuhangwu97/dsh-app-sdk/orchestration`](docs/tool-approval.md)<br>[智能补货（两级审批）](docs/replenishment.md) · [审批待办](docs/inbox.md) · [工具级审批](docs/tool-approval.md) · [长任务调度](docs/app-worker.md) |
| **4. 知识库、会话持久化与互动追问** | • **多源检索与行级隔离**：内联 Markdown 内存检索、PostgreSQL `FORCE RLS` + `pgvector` RRF 混合检索（含汉字二元分词）、Dify / RAGFlow 适配与断点增量同步<br>• **会话持久化与互动表单**：`POST /v1/conversations` 支持历史列表、刷新重连与取消；`ctx.ask` 主动追问、动态确认表单与宿主托管附件引用<br>• **强制引用与版本复核**：输出前全量复核模型见过的段落权限与文档版本，证据不足自动拒答 | [`@yuhangwu97/dsh-app-sdk/knowledge`](docs/rag.md)<br>[Dify / RAGFlow 授权](docs/knowledge-providers.zh-CN.md) · [Studio 选库发布](docs/studio-deploy.zh-CN.md#external-knowledge)<br>[退款端到端示例](docs/refund.md) · [PostgreSQL](docs/postgres.md#接入指南) · [增量同步](docs/sync.md) |
| **5. 独立前端客户端、React / Vue 与 Vercel AI SDK** | • **零依赖轻量客户端**：`@yuhangwu97/dsh-app-client`（与 SDK `/client`、`/vercel` 同源）提供 Fetch/SSE、`ClientError` 与业务会话 Bearer 传输（无 Cookie/重定向/模型密钥）<br>• **现成 UI 组件与 Hooks**：React / Vue 聊天组件（`DshChat` / `useDshChat`）、业务卡片、审批待办视图、`useDshTask` 与 `createDshTransport`（兼容 Vercel AI SDK `useChat`） | [`@yuhangwu97/dsh-app-client`](docs/light-client.md)<br>[轻量客户端](docs/light-client.md) · [React / Vue 组件](docs/chat-ui.md) · [任务恢复](docs/task-client.md) |
| **6. 多语言接入、生态复用与生产治理** | • **Go 与 Python** 提供基于标准库的本地 Agent、知识问答、持久化工作流及组合应用网关客户端<br>• **TypeScript 宿主** 提供 `loadExtensions`、上下文与配额预算、评测、OIDC、审计与 OpenTelemetry / Prometheus 可观测性 | [客户端兼容性](docs/client-compatibility.md) · [统一扩展](docs/app-extensions.md) · [生产预算与评测](docs/app-production.md) · [可观测性](docs/observability.md) · [安全模型](SECURITY.md) |

---

<a id="系统架构"></a><a id="architecture"></a>

## 架构总览

<p align="center"><a href="docs/architecture.md"><img src="docs/assets/overview-architecture.svg" width="100%" alt="DSH App SDK 系统架构总览：多语言 SDK、受信任宿主运行时与企业资产层"></a></p>

- **接入层（多语言 SDK & 前端组件）**：TypeScript、Go、Python 均支持进程内直调，也可与独立前端包 `@yuhangwu97/dsh-app-client`（React / Vue / Vercel `useChat`）及 OpenAPI 3.1 客户端一起接入同一多租户网关；调用方仅持业务会话、零模型密钥。
- **核心层（受信任宿主运行时与多租户网关）**：集中托管 OIDC/目录身份校验、配额预算、HMAC 审计，运行 `createApp` / 业务预设 / 会话存储 / 多级审批 / 长任务调度，并通过 `127.0.0.1` 临时回环代理隔离零凭据 DSH 子进程。
- **资产层（企业现有生态）**：统一接入 HR / ERP / WMS 业务服务（`defineConnector` / `openapi()`）、PostgreSQL `FORCE RLS` + `pgvector`、Dify / RAGFlow、DeepSeek / OpenAI 兼容 / vLLM / Ollama 模型，以及 MCP、Skills 与 DSH 插件。

> 深入阅读[架构设计与 5 项 ADR](docs/architecture.md)（含[零信任安全边界图](docs/assets/security-boundary.svg)、[5 层严格单向依赖图](docs/assets/layers-architecture.svg)与 CI 门禁 `npm run check:layers`）。

---

<a id="快速开始"></a><a id="10-秒看懂代码"></a>

## 快速开始

以下命令固定使用已发布的 **npm SDK 0.8.0** 和同版 GitHub 浏览器客户端，服务端需 **Node.js 24.9+**。0.8.0 包含连接器映射、补货与 TypeScript 审批待办。按应用绑定已授权知识源，以及在回读受保护的会话历史和任务结果前复核证据，需要使用当前 `main` 构建。参阅[分发说明](docs/distribution.md#中文说明)、[更新日志](CHANGELOG.md)和[知识源配置](docs/app-presets.md)。

```sh
# 1) 服务端安装完整 SDK 并启动本地调试器（离线脚本模型，无需密钥）
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.8.0
npx --no-install dsh-app dev

# 2) 独立前端项目（已有网关时，仅装零依赖轻量客户端）
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0/yuhangwu97-dsh-app-client-0.8.0.tgz
```

**v0.11.0 未发布候选（`main` 源码）**。企业模型网关 `createModelGateway` 为 Studio 已发布应用提供按应用分配、启停和审计的非流式文本路由。平台启用后，租户管理员也可维护动态供应商和模型。Studio 模型评测中心用同一批样本评测多条模型路由，支持匿名评分和质量、成本对比。智能路由支持按应用配置备用路由。通用 `createAgent` 由宿主选择 Harness 或进程内 `protocol: 'host'` 模型适配器。升级前先排空并核对旧队列。[更新日志](CHANGELOG.md#unreleased) · [企业模型网关](docs/model-gateway.zh-CN.md) · [企业模型管理](docs/model-center.zh-CN.md#启用模型管理) · [模型评测](docs/model-evaluation.zh-CN.md) · [宿主模型运行时](docs/host-runtime.md#中文说明) · [手工验收](docs/sdk-rollout.md)

[Prompt 管理](docs/prompt-center.zh-CN.md) · [Prompt 回归评测](docs/regressions.zh-CN.md) · [应用可观测中心](docs/app-observability.zh-CN.md)

### 1. 30 秒体验完整业务智能体（零密钥离线运行）

```sh
# 智能库存补货（跨仓调拨 + 采购/财务两级审批 + 审批待办页）
npx --package=@yuhangwu97/dsh-app-sdk@0.8.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts && npm start

# 六大业务域办公智能体（人事 / 财务 / 库存 / 采购 / 销售 / 工单）
npx --package=@yuhangwu97/dsh-app-sdk@0.8.0 dsh-app init office ./travel-agent
cd travel-agent && npm install --ignore-scripts && npm start
```

> 也可直接下载开箱 ZIP：[智能补货 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)）· [办公智能体 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256)）；其他脚手架：`dsh-app init web`、`dsh-app init returns`、`dsh-app add business`、`dsh-app add openapi --ui`。

### 2. 代码接入：一个 `createApp()` 贯通全链路（`/app`）

定义一次 `createApp()`，即可同时获得进程内 `app.run()`、Zod 强类型 `app.generate()`、实时事件流 `app.stream()` 与 HTTP/SSE 服务 `app.handler`（详见[组合式应用文档](docs/composed-app.md)）：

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

// 1) 带引用与工具回执的问答
const reply = await app.run(session, '订单 A41 还能退货吗？', { thread: 'returns-41' })

// 2) 直接返回经 Zod 严格校验的业务对象 data
const structured = await app.generate({
  session,
  input: '订单 A41 还能退货吗？',
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})

// 3) 同一实例直接挂载 HTTP/SSE 服务（POST /v1/app）
createServer(app.handler).listen(8787, '127.0.0.1')
```

<details>
<summary><strong>示例 A：浏览器事件流（<code>/client</code>）、React/Vue 聊天组件与 Vercel AI SDK <code>useChat</code>（<code>/vercel</code>）</strong></summary>

```ts
// 浏览器零依赖事件流客户端（仅携带业务会话 Bearer Token）
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
}
```

```tsx
// 对接 Vercel AI SDK useChat（兼容 ai@7 ChatTransport<UIMessage>）
import { useChat } from '@ai-sdk/react'
import { createDshTransport } from '@yuhangwu97/dsh-app-sdk/vercel'

const transport = createDshTransport({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
export const useHandbook = () => useChat({ transport })
```

> 受保护的问答使用 SSE 时，服务端可先发送状态、进度和心跳。权限检查和所需的证据复核通过后，才发送正文和引用。校验失败时返回错误。参阅[SSE 事件](docs/runtime-events.md)、[React / Vue 组件](docs/chat-ui.md)和[审批待办](docs/inbox.md)。

</details>

<details>
<summary><strong>示例 B：从 OpenAPI 一键生成带审批的业务写工具（<code>openapi()</code> + <code>app.resume()</code>）</strong></summary>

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

> 详见[OpenAPI 工具](docs/openapi-tools.md)、[连接器映射](docs/connector-mapping.md)与[工具级审批](docs/tool-approval.md)。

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

> 完整离线示例：[`clients/go/examples/inprocess/main.go`](clients/go/examples/inprocess/main.go) · [Go 组合应用客户端](clients/go/examples/composed/main.go) · [Go SDK 文档](clients/go/README.md)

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

> 完整离线示例：[`clients/python/examples/inprocess.py`](clients/python/examples/inprocess.py) · [Python 组合应用客户端](clients/python/examples/composed.py) · [Python SDK 文档](clients/python/README.md)

</details>

---

<a id="三语言能力一览"></a><a id="three-language-sdk"></a>

## 多语言 SDK 与前端传输一览

| 能力 | TypeScript SDK / 浏览器客户端 0.8.0 | Go 1.22+ / Python 3.10+ |
| --- | --- | --- |
| 本地 Agent 与组合应用 | Node.js 进程内 Agent，`/v1/app` JSON / SSE | 进程内 Agent，`/v1/app` JSON / SSE 客户端 |
| [任务 HTTP](docs/task-client.md) | `start`、`status`、`cancel`、`result`，另有客户端 `watch` | `main` 源码支持这四个 HTTP 动作 |
| [审批待办 Inbox](docs/inbox.md) | `/v1/inbox` 服务端与 TypeScript 客户端 | `main` 源码支持列表、查原单、审批或核单、转交和撤回 |
| [会话 HTTP 契约](docs/conversations.openapi.json) | `/v1/conversations` 客户端 | `main` 源码支持 `list`、`read`、`send`、`answer`、`cancel`、`review` 和按需启用的业务卡片 |
| [React / Vue](docs/chat-ui.md) 前端组件 | 由 TypeScript 浏览器客户端提供 | — |

会话使用同一 `main` 提交的 Go 或 Python 客户端与网关，在预设应用中启用 `conversations`。Go 用 `WithCards()` 请求卡片，Python 同步和 `asyncio` 客户端用 `cards=True`。[会话与卡片](docs/client-compatibility.md#conversations-and-cards)

Go 和 Python 版本独立于 npm 包。选型与升级时核对[客户端兼容性](docs/client-compatibility.md)、[Go SDK](clients/go/README.md)和 [Python SDK](clients/python/README.md)。其他语言可参考 [HTTP 契约](docs/http.md#中文说明)。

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
| **多语言与可观测** | [TypeScript / Go / Python 的进程内调用、网关契约与可观测性](https://yuhangwu97.github.io/dsh-app-sdk/articles/multi-language-observability/) | Go/Python 零依赖进程内运行时、统一网关 SSE/409 回执、无 PII OTel/Prometheus |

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

接入目标环境时，按[手工验收清单](docs/sdk-rollout.md)记录身份撤权、补货回执、任务恢复、跨语言和容量结果。

[智能补货](docs/replenishment.md) · [办公智能体](docs/business.md) · [连接器映射](docs/connector-mapping.md) · [领域模板](docs/business-templates.md) · [审批待办](docs/inbox.md) · [组合式应用](docs/composed-app.md) · [轻量客户端](docs/light-client.md) · [中文开发指南](README.zh-CN.md) · [架构设计](docs/architecture.md) · [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) · [反馈问题](https://github.com/yuhangwu97/dsh-app-sdk/issues)
