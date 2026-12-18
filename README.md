<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness 的开源企业级 AI Agent SDK"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.1.0"><img src="https://img.shields.io/badge/npm-v0.1.0-0ea5e9?style=flat-square" alt="npm v0.1.0"></a>
  <a href="#三语言能力一览"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><strong>官网</strong></a> ·
  <a href="#系统架构">架构总览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#三语言能力一览">三语言 SDK</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/docs/reference/">接口参考</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/plugins/">插件目录</a> ·
  <a href="README.zh-CN.md">中文开发指南</a>
</p>

**DSH App SDK** 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的开源企业级 AI Agent SDK：**TypeScript / Node.js、Go、Python** 三大语言均支持**进程内直调**与**零信任多租户 HTTP/SSE 网关**双模式接入。业务系统始终掌控用户身份、数据权限、模型密钥与人工审批；配套的[应用工坊与知识工作台](#可选配套应用)仅为可选前端，不依赖即可独立使用全部 SDK 能力。

<a id="系统架构"></a><a id="architecture"></a>

## 架构总览

<p align="center"><a href="docs/architecture.md"><img src="docs/assets/overview-architecture.svg" width="100%" alt="DSH App SDK 系统架构总览：多语言 SDK、受信任宿主运行时与企业资产层"></a></p>

- **接入层（三语言 SDK & 可选 UI）**：TypeScript、Go、Python 均支持进程内直调，也可与 OpenAPI 3.1 客户端一起通过 `/v1/*` HTTP/SSE 接入同一多租户网关；调用方仅持业务会话、零模型密钥。
- **核心层（受信任宿主运行时与多租户网关）**：集中托管 OIDC/TOCTOU 鉴权、配额审计、`createAgent` / DAG / 持久化审批，并通过 `127.0.0.1` 单次回环代理隔离零凭据 DSH 子进程（默认禁用内置 Shell / FS）。
- **资产层（企业现有生态）**：统一接入 PostgreSQL `FORCE RLS` + `pgvector`、Dify / RAGFlow 知识库，DeepSeek / OpenAI 兼容 / vLLM / Ollama 模型，以及 MCP、Skills、DSH 插件与企业连接器。

> 深入查看[架构设计与 5 项 ADR](docs/architecture.md)（含[零信任安全边界图](docs/assets/security-boundary.svg)、[5 层严格单向依赖图](docs/assets/layers-architecture.svg)与 `npm run check:layers` CI 守卫）。

<a id="快速开始"></a><a id="10-秒看懂代码"></a>

## 快速开始

安装核心 SDK（Node.js 24.9+；离线归档与 SHA-256 见[分发说明](docs/distribution.md#中文说明)，按层导入见[子路径清单](README.zh-CN.md#5-层严格单向架构与子路径导出)）：

```sh
npm install @yuhangwu97/dsh-app-sdk
```

用 `tool()` 声明带 Zod 契约与宿主授权校验的业务工具并交给 `createAgent()` 执行；默认 `scripted()` 离线零密钥跑通，注入 `DEEPSEEK_API_KEY`（或任意 OpenAI 兼容模型）即切换真实推理：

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
    ? { apiKey: process.env.DEEPSEEK_API_KEY }
    : { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, '订单 A41 还剩 4 天可退。') },
})

const res = await agent.run('订单 A41 还能退货吗？', { tenant: 'shop', user: 'lin' })
console.log(res.text, res.receipts) // 订单 A41 还剩 4 天可退。 ['lookup_order']
```

**3 行 CLI 脚手架与社区插件复用**（安装第三方插件前请先审核[源码与依赖](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)，完整模板见[独立快速开始](docs/quickstart.zh-CN.md)）：

```sh
npx --no-install dsh-app init support service-desk                                # 生成智能客服模板（离线运行）
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust              # 隔离环境信任安装 DSH 插件
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

<a id="三语言能力一览"></a><a id="three-language-sdk"></a>

## 三语言 SDK（进程内直调 · 统一网关双模式）

**TypeScript、Go、Python** 三大语言均支持两种一等接入模式（完整矩阵见[客户端兼容性](docs/client-compatibility.md)）：

- **进程内模式（In-Process Mode，零 Node.js 依赖）：** Go（1.22+）与 Python（3.10+）均为纯标准库零外部依赖实现，直接在业务进程内运行受权业务工具、原生工具调用 Agent、租户/ACL 知识库与引用复核、持久化审批与回执对账工作流，并可选通过本机回环桥（Go `StartDSHBridge` / Python `DSHBridgeServer`）隔离运行 DSH 子进程插件。
- **HTTP 网关模式（HTTP Gateway Mode）：** 由 Node.js 宿主统一保管模型密钥与租户授权，三语言对等覆盖 `run` / `chat` / `team` / `search` / `ask` / `sync` 六大操作、SSE 进度流、并发工作流、409 部分同步回执与运维探针。

| 语言 / 运行时 | 进程内模式（零网关 / 零外部依赖） | HTTP 网关模式 | 文档与示例 |
| --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | `tool` · `createAgent` · `askKnowledge` · `dag()` · `durableWorkflow` · 回环 DSH 桥 | 多租户 HTTP/SSE 宿主 · 6 大接口 · `/healthz` `/readyz` `/metrics` · OTel | [Node.js 指南](docs/node-api.zh-CN.md) · [客服示例](examples/templates/support.mjs) |
| **Go 1.22+** | `NewTool` · `NewAgent` · `AskKnowledge` · `NewDurableWorkflow` · `StartDSHBridge` | 标准库 `Client` · 6 大接口 · `Workflow` / `Parallel` · SSE · `AsSyncConflict` | [Go SDK](clients/go/README.md) · [进程内示例](clients/go/examples/inprocess/main.go) · [网关示例](clients/go/examples/workflow/main.go) |
| **Python 3.10+** | `tool` · `create_agent` · `ask_knowledge` · `durable_workflow` · `DSHBridgeServer`（同步/异步） | 同步 `Client` / `asyncio` `AsyncDshClient` · 6 大接口 · `AsyncWorkflow` · `SyncConflictError` | [Python SDK](clients/python/README.md) · [进程内示例](clients/python/examples/inprocess.py) · [网关示例](clients/python/examples/workflow.py) |
| **其他语言（HTTP）** | 不适用（仅网关契约） | [OpenAPI 3.1](docs/openapi.json) REST / SSE · `reportPartial` · `/healthz` `/readyz` `/metrics` | [HTTP 协议](docs/http.md#中文说明) · [兼容矩阵](docs/client-compatibility.md) |

> 进程内模式下三语言均原生支持 CAS 检查点与 `reconcileOnError` 回执对账持久化审批流；接入共享 HTTP 网关时，跨服务共享的 PostgreSQL 持久化审批与模型密钥集中在 Node.js 宿主托管，知识写入（`sync`）默认关闭且需显式授权。

<a id="核心优势"></a><a id="核心架构边界"></a>

## 核心企业能力

- **零信任宿主隔离**：真实 LLM API Key、数据库连接池与会话留在宿主进程，DSH 隔离子进程默认禁用内置 Shell / FS 工具（[安全模型](SECURITY.md) · [隔离部署](docs/enterprise.md)）。
- **全链路 TOCTOU 复核**：在准入、模型调用、每次工具执行与引用重载前实时复验身份、租户与读者范围，防止运行中途撤权绕过（[多租户网关](docs/tenant-gateway.md) · [组织权限](docs/organization.md)）。
- **PostgreSQL `FORCE RLS`**：数据库引擎层按 `read` / `ingest` / `workflow` 分权强制行级租户隔离，支持幂等增量同步与断点恢复（[PostgreSQL 适配器](docs/postgres.md#接入指南) · [增量同步](docs/sync.md)）。
- **回执对账的持久化审批**：原子 CAS 状态转移支持重启续跑，下游超时通过权威回执对账杜绝重复扣款或重复写入（[持久化审批](docs/durable.md#reconcile-an-uncertain-step) · [审计日志](docs/audit.md)）。
- **全生态复用与生产可观测**：开箱对接 Dify / RAGFlow、[MCP](docs/mcp.md)、[Agent Skills](docs/skills.md)、[DSH 插件](docs/community.md#中文说明)（[`loadApprovedPlugins`](examples/approved-plugins.mjs)）及 `/healthz` `/readyz` `/metrics` / OpenTelemetry 与[六项生产验收](docs/production.md)（[可观测性](docs/observability.md)）。

<a id="可选配套应用"></a>

## 可选配套应用

SDK 本身零前端依赖；若团队需要现成的低代码管理台或可二开员工工作台，可按需启用以下配套应用，或下载一体化 [dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)）：

| 配套应用 | 定位与适用场景 | 启动与文档 |
| --- | --- | --- |
| **企业应用工坊（Studio · `apps/console`）** | 管理员低代码画布编排、应用市场、知识检索、任务队列、调度、Webhook 与 OIDC/API Key 管理台 | `npm run studio` · [应用工坊文档](docs/studio.zh-CN.md) · [Docker 部署](docs/studio-deploy.zh-CN.md) |
| **企业知识工作台（Workbench · `apps/enterprise-web`）** | 基于 React 18 + DSH AppFrame 的轻量可二开员工检索/问答前端模板 | `npx --no-install dsh-app init enterprise my-service` · [工作台指南](examples/templates/enterprise.md) |

<a id="深入文档导航"></a>

---

[中文开发指南](README.zh-CN.md) · [架构设计](docs/architecture.md) · [原生 DSH 客户端](docs/dsh.md#native-client) · [开发插件](docs/plugin-development.md) · [DSH 生态方案](https://yuhangwu97.github.io/dsh-app-sdk/docs/ecosystem/) · [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) · [反馈问题](https://github.com/yuhangwu97/dsh-app-sdk/issues)
