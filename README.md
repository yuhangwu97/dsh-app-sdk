<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness 的开源企业级 AI Agent SDK"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><strong>官网</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#四语言能力一览">四语言 SDK</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/docs/reference/">接口与方法</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/plugins/">插件目录</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="LICENSE">MIT</a>
</p>

**DSH App SDK** 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的开源企业级 AI Agent SDK —— 在 **TypeScript / Node.js** 服务中直接嵌入，或让 **Go、Python、Java 17** 服务统一调用同一个[零信任多租户网关](#四语言能力一览)。业务系统始终掌控用户身份、数据权限与最终审批；配套的[应用工坊与知识工作台](#可选配套应用非-sdk-必需)仅为可选前端，不依赖即可独立使用全部 SDK 能力。

<a id="快速开始"></a>
<a id="10-秒看懂代码"></a>

## 核心代码：30 秒看懂 SDK

用 `tool()` 声明带 Zod 契约和宿主权限校验的业务工具，再交给 `createAgent()` 执行；默认用 `scripted()` 离线跑通，注入 `DEEPSEEK_API_KEY`（或任意 OpenAI 兼容模型）即切入真实推理：

```ts
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookupOrder = tool({
  name: 'lookup_order',
  description: '查询当前登录用户的订单退货剩余天数',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ days: z.int().nonnegative() }),
  authorize: (who, { id }) => who.tenant === 'shop' && who.user === 'lin' && id === 'A41',
  execute: ({ id }) => ({ days: id === 'A41' ? 4 : 0 }),
})

const agent = createAgent({
  tools: [lookupOrder],
  requiredTools: ['lookup_order'],
  model: process.env.DEEPSEEK_API_KEY
    ? { apiKey: process.env.DEEPSEEK_API_KEY } // 也支持 OpenAI 兼容模型（protocol: 'openai'）
    : { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, '订单 A41 还剩 4 天可退。') },
})

const res = await agent.run('订单 A41 还能退货吗？', { tenant: 'shop', user: 'lin' })
console.log(res.text, res.receipts) // 订单 A41 还剩 4 天可退。 ['lookup_order']
```

### 安装 SDK（Node.js 24.9+）

```sh
npm install @yuhangwu97/dsh-app-sdk
```

- **离线归档与校验**：如需跳过 npm 仓库或执行离线签名校验，可直接下载 [0.1.0 归档包](https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz)（[SHA256SUMS](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS)）或 [GitHub Releases](https://github.com/yuhangwu97/dsh-app-sdk/releases)（详见[安装与校验说明](docs/distribution.md#中文说明)）。
- **模块化子路径导出**：除根入口 `@yuhangwu97/dsh-app-sdk` 外，支持按 5 层单向架构按需导入 `/runtime`、`/gateway`、`/postgres`、`/orchestration`、`/governance`、`/knowledge`、`/connectors`、`/contracts`、`/tooling`、`/testing` 与 `/native`（见[子路径清单](README.zh-CN.md#5-层严格单向架构与子路径导出)）。

<a id="four-language-parity"></a>

## 四语言能力一览

Node.js 宿主集中保管模型密钥并强制校验租户权限；**TypeScript、Go、Python、Java 17** 均具备 6 大网关接口（`run` / `chat` / `team` / `search` / `ask` / `sync`）、SSE 进度流、并发工作流、409 部分同步回执与运维探针的完整对等能力：

| 语言 / 运行时 | 核心客户端与异步 | SSE 进度流 | 并发工作流 | 409 部分同步回执 | 健康 / 指标 / 追踪 | 文档与示例 |
| --- | --- | --- | --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | 进程内直调 + 多租户 HTTP 网关 | 原生 SSE 发射 | `dag()` + `durableWorkflow()` | `reportPartial` | `/healthz` `/readyz` `/metrics` + OTel | [Node.js 指南](docs/node-api.zh-CN.md) · [客服示例](examples/templates/support.mjs) |
| **Go 1.22+** | 标准库 `Run/Chat/Team/Search/Ask/Sync` | 回调流式 | `Workflow` + `Parallel` / `ParallelStep` | `ReportPartial` + `AsSyncConflict` | `Healthz/Readyz/Metrics` + `WithRequestID` | [Go SDK](clients/go/README.md) · [工作流示例](clients/go/examples/workflow/main.go) |
| **Python 3.10+** | 同步 `Client` + `asyncio` `AsyncDshClient` | 同步/异步回调 | `Workflow` & `AsyncWorkflow` | `report_partial` + `SyncConflictError` | `healthz/readyz/metrics` + `request_id` | [Python SDK](clients/python/README.md) · [工作流示例](clients/python/examples/workflow.py) |
| **Java 17 / Spring Boot** | `DshClient` / `DshGateway` + Spring Boot Starter | `GatewayEvent` 回调流式 | `DshWorkflow` (`step/branch/parallel`) | `reportPartial` + `DshException.completed()` | `healthz/readyz/metrics` + `X-Request-Id` | [Java SDK](clients/java/README.md) · [Spring 示例](clients/java/examples/support) |
| **其他语言（HTTP）** | [OpenAPI 3.1](docs/openapi.json) 全接口 | `Accept: text/event-stream` | 宿主侧另行编排审批 API | `reportPartial: true` | `GET /healthz` `/readyz` `/metrics` | [HTTP 协议](docs/http.md#中文说明) · [兼容矩阵](docs/client-compatibility.md) |

> Go / Python / Java 的本地工作流在调用方进程执行；跨进程重启可恢复的人工审批由 Node.js 宿主侧[持久化工作流](docs/durable.md)托管。知识写入（`sync`）默认关闭，需显式授权开启。

<a id="系统架构"></a>
<a id="architecture"></a>

## 系统架构

**零信任宿主安全边界与四语言多租户网关**（模型密钥、数据库凭据与 TOCTOU 授权校验始终留在受信任宿主，DSH 隔离子进程默认禁用内置 Shell / FS 工具）：

<p align="center">
  <a href="docs/architecture.md"><img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK — 零信任宿主安全边界、隔离子进程运行时与四语言多租户网关"></a>
</p>

**5 层严格单向依赖架构（CI 强校验：`119` 模块 · `580` 内部导入 · `0` 循环依赖）**，支持按层子路径按需导入：

<p align="center">
  <a href="docs/architecture.md"><img src="docs/assets/layers-architecture.svg" width="100%" alt="DSH App SDK — 5 层严格单向架构（119 模块 · 580 内部导入 · 0 循环依赖）"></a>
</p>

> 完整分层规则与 5 项架构决策记录（ADR-001 ~ ADR-005）见 [架构设计文档](docs/architecture.md)，本地复验可运行 `npm run check:layers`。

<a id="核心优势"></a>
<a id="核心架构边界"></a>

## 开发者核心能力

| 能力域 | 解决什么工程问题 | 文档与入口 |
| --- | --- | --- |
| **宿主-子进程零信任隔离** | 模型密钥与业务凭据永不传入 DSH 子进程，默认禁用内置 Shell / FS 工具 | [安全模型](SECURITY.md) · [架构设计](docs/architecture.md) · [隔离部署](docs/enterprise.md) |
| **运行中途撤权（TOCTOU）** | 工具调用、知识检索与审批前逐次实时复核身份、租户与读者范围 | [业务工具与授权](docs/node-api.zh-CN.md) · [多租户网关](docs/tenant-gateway.md) · [组织权限](docs/organization.md) |
| **PostgreSQL `FORCE RLS`** | 数据库层强制行级租户隔离，支持增量同步与批次断点恢复 | [PostgreSQL 适配器](docs/postgres.md#接入指南) · [增量同步](docs/sync.md) |
| **回执对账的持久化审批** | 服务重启后无缝恢复人工审批，下游超时通过回执对账避免重复写入 | [持久化工作流与回执](docs/durable.md#reconcile-an-uncertain-step) · [审计日志](docs/audit.md) |
| **RAG / MCP / Skills / DSH 插件复用** | 接入 Dify、RAGFlow、MCP Server、Agent Skills 与已审核 DSH 插件 | [RAG](docs/rag.md) · [MCP](docs/mcp.md) · [Skills](docs/skills.md) · [插件接入](docs/community.md#中文说明) · [`loadApprovedPlugins`](examples/approved-plugins.mjs) · [答案核对](docs/answer-validation.md) |
| **可观测性与生产探针** | 内置 `/healthz`、`/readyz`、`/metrics`、OpenTelemetry、Prometheus 与验收套件 | [可观测性与探针](docs/observability.md) · [已有验证记录](docs/production-checks.md) · [生产验收](docs/production.md) |

### 复用 DSH 社区插件（3 行 CLI）

先审核[插件源码及依赖](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)，在隔离环境执行 `--trust` 安装并调用（第三方插件会在当前进程执行代码）：

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

### CLI 快速生成业务模板

```sh
npx --no-install dsh-app init support service-desk     # 智能客服 + 工具授权（离线运行：npm start -- A41）
npx --no-install dsh-app init enterprise my-service    # Node.js 网关 + 可二开企业工作台
```

另有 `knowledge`、`general`、`approval` 模板，详见[按场景选模板](README.zh-CN.md#从一个业务场景开始) · [独立安装与校验](docs/quickstart.zh-CN.md)。

## 可选配套应用（非 SDK 必需）

本项目以**开发者 SDK** 为核心。如果团队还需要现成的低代码管理台或可二开员工前端，可按需选用以下配套应用（独立于 SDK 使用）：

| 配套应用 | 定位与适用场景 | 启动与文档 |
| --- | --- | --- |
| **企业应用工坊（Studio · `apps/console`）** | 面向管理员的低代码画布编排、应用市场、知识/向量检索、任务队列、定时调度、Webhook、连接器与 OIDC/API Key 管理台 | 工作空间内运行 `npm run studio`（或 `npx --no-install dsh-app console --studio`）· [应用工坊文档](docs/studio.zh-CN.md) · [Docker 部署指南](docs/studio-deploy.zh-CN.md) |
| **企业知识工作台（Workbench · `apps/enterprise-web`）** | 基于 React 18 + DSH AppFrame 的轻量可二开员工检索/问答前端模板，默认本机检索手册，按需开启实时模型与工单工具 | `npx --no-install dsh-app init enterprise my-service` · [工作台接入文档](examples/templates/enterprise.md) |

> **一体化工作空间下载**：[下载 `dsh-workspace.zip`](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)），解压后包含可编辑 React 前端、Node.js 网关与 SDK 归档。运行 `npm install --ignore-scripts && npm run studio` 可离线体验应用工坊；持久化部署请按[部署指南](docs/studio-deploy.zh-CN.md)执行 `npm run setup && npm run deploy`。

<a id="深入文档导航"></a>

[中文开发指南](README.zh-CN.md) · [架构设计](docs/architecture.md) · [原生 DSH 客户端](docs/dsh.md#native-client) · [开发插件](docs/plugin-development.md) · [DSH 生态方案](https://yuhangwu97.github.io/dsh-app-sdk/docs/ecosystem/) · [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) · [反馈问题](https://github.com/yuhangwu97/dsh-app-sdk/issues)
