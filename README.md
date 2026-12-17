<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK — 零信任企业级 AI Agent 运行时与四语言网关">
</p>

<h2 align="center">让 AI Agent 安全接入企业系统：密钥隔离、执行中撤权、防重复写入，一套网关打通 TS / Go / Python / Java</h2>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml"><img src="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml/badge.svg" alt="CI SDK Tests"></a>
  <a href="docs/architecture.md"><img src="https://img.shields.io/badge/Architecture-5_Layers_%C2%B7_0_Cycles-10b981?style=flat-square" alt="5-Layer Architecture · 0 Cycles"></a>
  <a href=".github/workflows/sdk.yml"><img src="https://img.shields.io/badge/Tests-415_Passing-0ea5e9?style=flat-square" alt="415 Tests Passing"></a>
  <a href="docs/client-compatibility.md"><img src="https://img.shields.io/badge/SDKs-TS_%C2%B7_Go_%C2%B7_Python_%C2%B7_Java_17-0f766e?style=flat-square" alt="TypeScript · Go · Python · Java 17"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11"><img src="https://img.shields.io/badge/Preview-v0.1.0--dev.11-f59e0b?style=flat-square" alt="Preview v0.1.0-dev.11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.en.md"><strong>English</strong></a> ·
  <a href="#10-秒看懂代码">10 秒看懂</a> ·
  <a href="#四语言能力一览">四语言 SDK</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="docs/architecture.md">架构设计</a> ·
  <a href="SECURITY.md">安全模型</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/">在线预览 ↗</a>
</p>

---

基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建的企业级 AI Agent 运行时与多租户网关，直接复用已有 Dify / RAGFlow / PostgreSQL / MCP / Skills 与业务 API，无需推翻现有架构。

## 核心优势

- **零信任隔离**：模型 API 密钥与数据权限永不离开宿主进程；子进程默认禁用 Shell / FS 内置工具，每次模型调用、工具执行与引用重载前实时重验身份，执行中途撤权（TOCTOU）立即中断。
- **生产级可靠**：PostgreSQL `FORCE RLS` 数据库级多租户隔离 + 审批后下游回执对账（绝不盲目重试不确定写入）+ 内置 OpenTelemetry / Prometheus 与 `/healthz`、`/readyz`、`/metrics` 探针。
- **四语言一等公民**：TypeScript 进程内原生嵌入，Go、Python（同步 + `asyncio` 异步）与 Java 17（Spring Boot Starter）全量对等支持 6 大网关接口、SSE 实时进度、并发工作流、409 部分同步回执与运维探针。

## 10 秒看懂代码

在宿主侧用 `tool()` 强制执行业务鉴权与 Zod 输出裁剪（未声明的内部字段永不泄漏给模型），`createAgent()` 可无缝切换 DeepSeek / OpenAI 兼容模型与离线脚本验证：

```ts
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookupOrder = tool({
  name: 'lookup_order',
  description: '查询当前客户订单签收后的天数。',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ daysSinceDelivery: z.number().int().nonnegative() }),
  authorize: (p, { id }) => p.tenant === 'shop' && isOrderOwner(p.user, id),
  execute: ({ id }) => findOrder(id), // Zod 自动裁剪敏感字段后再返回给隔离 DSH 子进程
})

const agent = createAgent({
  tools: [lookupOrder],
  requiredTools: ['lookup_order'],
  model: process.env.DEEPSEEK_API_KEY
    ? { apiKey: process.env.DEEPSEEK_API_KEY } // 或 { protocol: 'openai', baseURL, name }
    : { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, '订单 A41 还剩 4 天退货期。') },
})
const result = await agent.run('订单 A41 还能退货吗？', { tenant: 'shop', user: 'lin' })
```

## 四语言能力一览

所有客户端共享同一套多租户网关与安全边界（完整能力矩阵见 [客户端兼容性](docs/client-compatibility.md)）：

| 语言 / 运行时 | 网关 6 大接口 | SSE 进度流 | 并发工作流 | 409 部分同步回执 | 健康 / 指标 / `X-Request-Id` | 文档与示例 |
| --- | --- | --- | --- | --- | --- | --- |
| **TypeScript** (Node 24.9+) | 进程内直调 + HTTP 宿主 | 原生发射 | `dag()` + `durableWorkflow()` | `reportPartial` | `/healthz` `/readyz` `/metrics` + OTel | [Node.js SDK](docs/node-api.zh-CN.md) · [模板](examples/templates/README.md) |
| **Go** (1.22+) | `Run/Chat/Team/Search/Ask/Sync` | 回调流式 | `Workflow` + `Parallel` / `ParallelStep` | `ReportPartial` + `AsSyncConflict` | `Healthz/Readyz/Metrics` + `WithRequestID` | [Go SDK](clients/go/README.md) · [示例](clients/go/examples/workflow/main.go) |
| **Python** (3.10+) | 同步 `Client` + `AsyncDshClient` | 同步/异步回调 | `Workflow` & `AsyncWorkflow` (`parallel`) | `report_partial` + `SyncConflictError` | `healthz/readyz/metrics` + `request_id` | [Python SDK](clients/python/README.md) · [示例](clients/python/examples/workflow.py) |
| **Java 17** (Spring Boot) | `DshClient` / `DshGateway` + Starter | `GatewayEvent` 流式 | `DshWorkflow` (`step/branch/parallel`) | `reportPartial` + `DshException.completed()` | `healthz/readyz/metrics` + `X-Request-Id` | [Java SDK](clients/java/README.md) · [示例](clients/java/examples/support) |
| **任意语言 (HTTP)** | [OpenAPI 3.1](docs/openapi.json) | `text/event-stream` | 服务端持久化审批流 | `reportPartial: true` | `GET /healthz` `/readyz` `/metrics` | [HTTP 协议](docs/http.md#中文说明) · [可观测性](docs/observability.md) |

## 核心架构边界

<p align="center">
  <img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK 零信任宿主安全边界、隔离子进程运行时与多语言网关架构图">
</p>

外部 TS / Go / Python / Java 服务仅携带业务登录会话调用网关，不接触模型密钥；Node.js 宿主统一把控身份映射、租户授权、知识可见性、配额与审计，DeepSeek Harness 在受控子进程中仅能通过回环代理调用宿主白名单工具。详见 [5 层架构与 ADR](docs/architecture.md) · [安全策略与威胁模型](SECURITY.md)。

## 快速开始

无需 API 密钥，3 条命令在本地跑通售后并行 DAG 与交互式企业管理控制台（需 **Node.js 24.9+**）：

```sh
git clone --branch v0.1.0-dev.11 --depth 1 https://github.com/yuhangwu97/dsh-app-sdk.git && cd dsh-app-sdk
npm ci --ignore-scripts && npm run demo:support
node dist/cli.js console --demo
```

> 已有项目可直接安装 [GitHub 预览包 v0.1.0-dev.11](docs/distribution.md#中文说明)（npm 公共包待发布），或在线体验 [四语言工作流导出](https://yuhangwu97.github.io/dsh-app-sdk/preview/workflow/) 与 [私有化部署试点](https://yuhangwu97.github.io/dsh-app-sdk/preview/deploy/)。

## 深入文档导航

| 主题 | 入口 |
| --- | --- |
| **中文开发指南** | [README.zh-CN.md](README.zh-CN.md)（完整接入指南、4 套应用模板、15,522 插件快照与子路径导入） |
| **四语言与协议** | [客户端兼容性](docs/client-compatibility.md) · [HTTP 网关](docs/http.md#中文说明) · [OpenAPI 3.1](docs/openapi.json) |
| **架构与安全** | [5 层架构与 ADR](docs/architecture.md) · [安全与威胁模型](SECURITY.md) · [PostgreSQL RLS](docs/postgres.md#接入指南) |
| **可观测与验收** | [可观测性与探针](docs/observability.md) · [六项生产验收](docs/production.md) · [企业管理控制台](docs/console.md) |
| **已有资产与插件** | [Dify / RAGFlow](docs/rag.md#中文说明) · [MCP 工具](docs/mcp.md#中文说明) · [Agent Skills](docs/skills.md#中文说明) · [社区插件](docs/community.md#中文说明) |
| **社区与变更** | [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) · [在线官网与预览 ↗](https://yuhangwu97.github.io/dsh-app-sdk/) |

> **诚实验证边界**：自动化已覆盖 5 层单向门禁（97 模块 / 0 循环）、415 项测试、打包冒烟、PostgreSQL `FORCE RLS` 隔离、OAuth 执行中途撤权与双容器隔离测试；真实企业 SSO、生产 Dify / RAGFlow 与官方付费 DeepSeek 接口需在你的目标环境联调验证（详见 [README.zh-CN.md](README.zh-CN.md#验证与部署边界)）。

---

<p align="center">
  <a href="LICENSE">MIT License</a> ·
  <a href="README.en.md">English README</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11">Preview v0.1.0-dev.11</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/issues">反馈问题</a>
</p>
