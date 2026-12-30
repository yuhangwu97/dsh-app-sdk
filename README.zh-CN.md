# DSH App SDK 中文开发指南

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 面向 DeepSeek Harness 的开源企业 AI Agent SDK"></a>
</p>

[中文速览](README.md) · [English](README.en.md) · [官网与演练场](https://yuhangwu97.github.io/dsh-app-sdk/) · [产品介绍视频（03:36）](https://yuhangwu97.github.io/dsh-app-sdk/#promo) · [包与环境](#包与环境要求) · [快速开始](#快速开始) · [核心开发体验](#核心开发体验) · [写护栏与扩展能力](#写护栏与-0140-扩展能力) · [统一工作台](#统一-dsh-workspace与-plugin-kit) · [升级与迁移](#升级与迁移)

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/#promo"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/promo-poster.png" width="100%" alt="点击观看产品介绍视频（1080p · 03:36）"></a>
</p>
<p align="center"><em><a href="https://yuhangwu97.github.io/dsh-app-sdk/#promo">点击封面在 GitHub Pages 播放 1080p 产品介绍视频（03:36）</a></em></p>

---

## 定位与架构边界

**像普通 SDK 一样构建 Agent 与企业应用，同时把写操作护栏与 DSH 生态能力安全接进来。** DSH App SDK 是构建在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 之上的企业级 AI Agent 应用 SDK：覆盖 `createAgent` / `createApp`、多租户网关、知识库与记忆、条件审批与持久化工作流/Saga、连接器、多语言客户端与可观测性，并附带薄 DSH 能力消费与治理层（`@yuhangwu97/dsh-app-sdk/capabilities`）及独立写护栏包（`@yuhangwu97/dsh-app-guardrails`）。

- **它是** 企业级 Agent 应用与写操作护栏 SDK（**18 个根运行时导出**，宿主/无 DSH 模式可用，DSH 插件代码隔离在子进程 worker 中运行）。
- **它不是** DSH UI 克隆、插件市场或 DSH 运行时替代品；宿主持有所有模型密钥、数据库池与业务凭据，DSH 子进程 0 凭据运行。

> 本项目为独立开源项目，与 DeepSeek 官方无隶属或背书关系。

---

## 包与环境要求

当前版本 **`0.16.0`**，全部 6 个包均已发布至 npm（同时在 [GitHub Release v0.16.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.16.0) 提供同版本离线 tarball 与 `SHA256SUMS`）：

| 包 | 内容 | 安装（`0.16.0`） |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` | 核心运行时、写审批、组合应用、知识、连接器、网关、`/capabilities`、`/testing` 与 `dsh-app` CLI（18 个根导出；核心体积预算 ≤30 MiB，实测 29.4 MiB / 30 个包） | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.16.0` |
| `@yuhangwu97/dsh-app-guardrails` | 独立写护栏内核、MCP 审批代理、HTTP Sidecar/OpenAPI、Write-Safe 自检及框架适配（不依赖核心 SDK 与 DSH，见[护栏包指南](docs/guardrails-package.md)） | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-guardrails@0.16.0` |
| `@yuhangwu97/dsh-app-studio` | 统一 DSH Workspace（控制台 + 对话审批工作台）、企业与生产验收器、Capabilities 策略台（见[Studio 包指南](docs/studio-package.zh-CN.md)） | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-studio@0.16.0` |
| `@yuhangwu97/dsh-app-runtime-dsh` | 可选 DSH 运行时包：固定 8 个 `@deepseek-ai/*@0.3.0-rc.4` 依赖，供 DSH 模式/插件/能力 worker 使用（Node `^24.22.3 \|\| >=26.13.1`；DSH 模式总预算 ≤750 MiB，实测 748.5 MiB / 670 个包） | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-runtime-dsh@0.16.0` |
| `@yuhangwu97/dsh-app-plugin-kit` | 面向插件作者与 CI 的 `dsh-plugin` CLI（`test` / `report` / `badge` / `matrix`），见[plugin-kit 指南](docs/plugin-kit.zh-CN.md) | `npm install --save-dev --save-exact --ignore-scripts @yuhangwu97/dsh-app-plugin-kit@0.16.0` |
| `@yuhangwu97/dsh-app-client` | 零运行时依赖 Fetch/SSE 浏览器客户端与 React、Vue、Vercel AI SDK 适配器（亦由 `/client` 与 `/vercel` 再导出） | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-client@0.16.0` |

### Node.js 与 DSH 运行时边界

* **核心 / 宿主模式（推荐默认）**：支持 **Node.js `>=22`**。不启动 DSH 运行时，核心包仅 ≤30 MiB，适合绝大多数接入自有模型网关、OpenAI/DeepSeek API 与企业后端的生产部署。
* **DSH 运行时模式**：`scripted`、DSH 原生模型与 DSH 插件需要安装 `@yuhangwu97/dsh-app-runtime-dsh`（固定 `@deepseek-ai/*@0.3.0-rc.4`；Node 引擎要求 **`^24.22.3 || >=26.13.1`**，Node 25 不支持）。从 `0.13.0` 起核心包不再默认安装 DSH（旧版 `0.12.0` 曾将 `0.2.2-rc.5` 作为核心可选依赖）；缺少运行时包时调用 DSH 模式会 fail-closed 返回 `NOT_CONFIGURED`。
* 运行 `npx dsh-app doctor` 可实时检查当前 Node 与运行时支持情况。

---

## 快速开始

### 1. 主推场景模板（离线可跑，Node.js 22+）

`dsh-app init` 收敛为 **3 个主推模板**（以及 22 个 secondary 模板，`approval` 为 `procurement-feishu` 的弃用别名，见[模板收敛](docs/template-convergence.md)）：

* **`replenishment`**（智能补货两级审批 + 断线对账）：
  ```sh
  npx --package=@yuhangwu97/dsh-app-sdk@0.16.0 dsh-app init replenishment ./restock-agent
  cd restock-agent && npm install --ignore-scripts
  npm start -- purchase      # 采购 + 财务两级审批 → PO-001
  npm start -- lost-reply    # 调拨已提交但回包丢失 → 查询回执对账
  ```
* **`procurement-feishu`**（30 分钟接 ERP：采购审批 + 飞书通知 + 幂等回执）：
  ```sh
  npx --package=@yuhangwu97/dsh-app-sdk@0.16.0 dsh-app init procurement-feishu ./erp-agent
  ```
  详见 [30 分钟接入你的 ERP](docs/erp-integration-30min.zh-CN.md) 与 [模板说明](examples/templates/procurement-feishu.md)。
* **`returns`**（退货审批与知识校验）。

<details>
<summary>从源码构建（含核心、Studio、plugin-kit、guardrails 与统一工作台）</summary>

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npx --yes npm@11.21.3 ci --ignore-scripts
npm run build          # = build:core + build:studio + build:plugin-kit + build:guardrails + build:web
npm run check:docs     # 校验 README / llms.txt 的 DSH 与 Node 版本声明
npm run check:layers   # 校验 5 层单向依赖门禁（0 违规）
```

</details>

---

## 核心开发体验

### Layer 1：单 Agent 运行时（`createAgent`）

适合进程内嵌入式 Agent，无需网关。支持 `instructions`、`model: 'deepseek'` / `'deepseek-<name>'` 简写、可选 `who`（默认 `{ tenant: 'local', user: 'local' }`）、`run()` / `stream()` / `generate()` 与离线 `scripted()` / `cassetteModel()`：

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get order status',
  input: z.object({ id: z.string() }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'local' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  instructions: 'Answer using order data only.',
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: 'deepseek', // 服务端读取 DEEPSEEK_API_KEY；离线测试可用 scripted(...)
})
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

### Layer 2：组合应用与 HTTP/SSE 网关（`createApp`）

`createApp` 返回统一的 `DshApp`（`run`、`generate`、`stream`、`streamText`、`approvalStatus`、`resume`、`handler`、`listen`、`close`），同一份定义可进程内调用也可直接挂载 HTTP/SSE：

```ts
import { createServer } from 'node:http'
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  tenant: 'shop',
  authenticate, // 宿主会话解析 -> { tenant, user } | null
  model,        // 宿主持有模型，或离线 scripted() / cassetteModel()
  instructions: 'Answer using order data and return policy; never promise refunds.',
  knowledge: [{ id: 'returns', revision: '7', markdown: 'Items can be returned within 7 days of delivery.' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: input }),
  tools: [lookupOrder],
})

const reply = await app.run(session, 'Can I still return order A41?', { thread: 'returns-41' })
const structured = await app.generate(session, 'Can I still return order A41?', {
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})

createServer(app.handler).listen(8787, '127.0.0.1')
```

---

## 写护栏与 0.14.0 扩展能力

| 模块与子路径 | 核心能力 | 详细指南 |
| --- | --- | --- |
| **写审批与持久化**（`/orchestration`） | 条件审批、`approval.idempotencyKey` 业务键去重、CAS 检查点、`reconcile` 对账、`workflow({ durable })`、`createSaga` 逆序补偿 | [工具审批](docs/tool-approval.md) · [持久化](docs/durable.md) · [Saga](docs/saga.md) |
| **独立写护栏包**（`dsh-app-guardrails`） | 框架无关护栏内核、MCP 审批代理、HTTP Sidecar/OpenAPI、Write-Safe 自检、多级审批收件箱与 Vercel AI SDK / LangGraph 适配 | [护栏包指南](docs/guardrails-package.md) · [Write-Safe 自检](docs/write-safe-conformance.md) |
| **中间件与定义注册表**（`/runtime`） | `wrapTool` / `wrapModel`（retry/cache/redact/timeout/fallback/routing）、`definePrompt` / `defineAgent` + CAS/canary/rollback | [中间件](docs/middleware.md) · [定义与注册表](docs/definitions.md) |
| **互操作协议与 Edge**（`/gateway`） | OpenAI 兼容端点（`/v1/chat/completions`）、可恢复 SSE、A2A Server、MCP Server、Edge/Serverless 处理器（Vercel/CF/Deno/Bun） | [OpenAI 兼容](docs/openai-compatible.md) · [A2A/MCP](docs/a2a-mcp-server.md) · [Edge](docs/edge-serverless.md) |
| **知识、记忆与连接器** | `askKnowledge` 引用校验、PostgreSQL `FORCE RLS` + `pgvector`、Dify/RAGFlow、`defineConnector`/GraphQL/Webhook/OAuth、上下文工程 | [知识 API](docs/knowledge-api.zh-CN.md) · [记忆深度](docs/memory-depth.md) · [上下文工程](docs/context-engineering.md) |
| **DSH 能力治理层**（`/capabilities`） | 原生只读 `web`、出站通知、DSH 插件接入（默认强制审批 `requiresApproval: true`）、策略 allow/deny/approval、配额与审计 | [能力层指南](docs/capabilities.zh-CN.md) · [企业设计](docs/enterprise-capability-design.md) |
| **测试、Eval 与可观测**（`/testing`） | `scripted`、`cassetteModel`、Eval 基准与 `dsh-app eval`、Trace 时间线/`traceAt`/成本归因、OTel/Prometheus | [测试](docs/testing.zh-CN.md) · [Eval](docs/eval.md) · [Trace 可观测](docs/trace-observability.md) |
| **多语言与前端 SDK** | 零运行时依赖浏览器客户端（`/client`、React/Vue/Vercel）、UI Kit 审批/引用卡片、纯标准库 Go 1.22+ 与 Python 3.10+ | [UI SDK](docs/ui-sdk.md) · [客户端兼容性](docs/client-compatibility.md) |

> **成熟度与边界**：核心写护栏、审批、工作流与离线测试具备完整确定性测试（`1010+` 通过）；部分扩展模块（11 个厂商写入 recipe 骨架、SIEM/OPA/SCIM/Edge 适配及结构化框架适配）为离线/结构验证，尚未针对真实第三方厂商 API 线上验收。完整边界列表见 [`docs/unreleased.md`](docs/unreleased.md)。

---

## 统一 DSH Workspace 与 plugin-kit

### 企业控制台与工作台（`@yuhangwu97/dsh-app-studio`）

Studio 将管理控制台与员工工作台合二为一（基于 DeepSeek Harness `AppFrame`），提供**对话驱动交互审批表单**、可视化审批收件箱与护栏检查器、应用预算、能力策略编辑器、操作审计与知识库检索。本地回环演示默认免密直进；生产配置 `DSH_SESSION_TOKEN` 自动保持严格鉴权：

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.16.0 @yuhangwu97/dsh-app-studio@0.16.0
npx --no-install dsh-app init enterprise my-service
cd my-service && npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

<p align="center">
  <a href="docs/assets/chat-approval-form.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/chat-approval-form.png" width="100%" alt="DSH Workspace 对话驱动采购审批表单"></a>
</p>
<p align="center"><em>统一 DSH Workspace：自然语言触发写护栏并原地弹出可编辑审批表单（<a href="docs/assets/studio-approvals.png">审批收件箱截图</a> · <a href="docs/assets/enterprise-workbench.png">知识检索截图</a>）。</em></p>

更多运维命令（`dsh-app console`、`verify --enterprise`、`verify --production`）与 Docker 部署见 [Studio 包指南](docs/studio-package.zh-CN.md) 与 [Docker 部署指南](docs/studio-deploy.zh-CN.md)。

### 插件作者与 CI（`@yuhangwu97/dsh-app-plugin-kit`）

```sh
npm install --save-dev --save-exact --ignore-scripts @yuhangwu97/dsh-app-plugin-kit@0.16.0
npx --no-install dsh-plugin test <manifest.json | --profile <dir>> --report report.json
npx --no-install dsh-plugin badge report.json --output badge.svg
npx --no-install dsh-plugin matrix --dir reports/ --output matrix.html
```

完整报告 Schema、CI 片段与隔离说明见 [plugin-kit 指南](docs/plugin-kit.zh-CN.md)。

---

## 升级与迁移

* 从历史 `0.12.0` 升级至 `0.13.0+`（含 DSH 运行时拆分、宿主 Node 22+ 支持、独立护栏包与业务幂等键）：见 [0.12 → 0.13 迁移指南](docs/migration-0.12-to-0.13.md)。
* 从旧版 `0.11.0` 升级（根入口收缩为 18 个运行时导出、Studio 拆分至独立包、`createApp` 异步化、`DshError` 统一错误码）：运行 `npx dsh-app migrate [dir] --write --await` 并参考 [0.12 → 1.0 迁移指南](docs/migration-0.12-to-1.0.md)。
* 全部文档与版本校验清单见 [文档索引](docs/README.md)、[分发说明](docs/distribution.md) 与 [CHANGELOG](CHANGELOG.md)。
