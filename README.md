<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>基于 DeepSeek Harness 的企业级 AI Agent 应用 SDK + 薄 DSH 能力消费与治理层。</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0"><img src="https://img.shields.io/badge/npm-v0.12.0-0ea5e9?style=flat-square" alt="npm v0.12.0"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.en.md"><strong>English</strong></a> ·
  <a href="README.zh-CN.md">完整中文指南</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/">中文站点</a> ·
  <a href="docs/capabilities.zh-CN.md">能力层</a> ·
  <a href="docs/quickstart.zh-CN.md">文档</a> ·
  <a href="llms.txt">llms.txt</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

## 定位

**像普通 SDK 一样构建 Agent 与企业应用，同时把 DSH 生态能力安全接进来。** DSH App SDK 是构建在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 之上的企业级 AI Agent 应用 SDK。它本身就是完整的应用 SDK：`createAgent`/`createApp`、多租户网关、知识库与记忆、审批与持久化工作流、连接器、客户端与可观测性一应俱全。在此基础上，它还带一层**薄 DSH 能力消费与治理层**（`@yuhangwu97/dsh-app-sdk/capabilities`）：原生只读 web 与出站通知、工具型 DSH 插件接入、官方 DSH 预设、连接器目录与经审查的 MCP 预设——统一纳入策略、审批、配额、审计、可观测与 Studio 管控。

## 它是什么 / 它不是什么

- **它是** 企业级 Agent **应用** SDK（Agent、组合应用、网关、知识库、审批、工作流、Studio、客户端），外加一层让应用无需重新实现即可消费 DSH 生态能力的薄层。
- **它不是** DSH UI 克隆、插件市场或 DSH 运行时替代品。DSH 提供 harness/运行时，SDK 负责企业应用 + 治理侧。
- **它不是** 对官方 DSH 能力的重新实现：官方预设（`todo`、`time-context`、`tool-jobs`、`timeline` 等）经过验证并固定版本；官方连接器与 P3 MCP 预设通过 DSH 工具链列出和安装。
- 核心保持精简：**18 个根运行时导出**，宿主/无 DSH 模式可用（已含原生 `web`/`notify`），DSH 插件代码只在 DSH 子进程 worker 中运行——绝不在宿主中运行。

## 能力地图

| 领域 | 包含内容 | 入口 / 文档 |
| --- | --- | --- |
| Agent 运行时 | `createAgent`、宿主授权 `tool()`/`z`、`agent.run`/`stream`/`generate`、系统指令、宿主与 DeepSeek/OpenAI 兼容模型 | [Agent API](docs/agent-api.zh-CN.md) · [Node.js](docs/node-api.zh-CN.md) |
| 组合应用与工作流 | `await createApp(...)`（`DshApp`）、HTTP/SSE handler、应用预设、会话、`workflow()` / `workflow({ durable })`、DAG、Agent 团队、审批检查点 | [组合应用](docs/composed-app.md) · [工作流](docs/workflow.zh-CN.md) |
| 知识与记忆 | Markdown/Office 导入、分块、带引用校验的 `askKnowledge`、PostgreSQL RLS + pgvector 混合检索、Dify/RAGFlow 同步、会话记忆 | [知识 API](docs/knowledge-api.zh-CN.md) · [RAG](docs/rag.md) |
| 业务连接器 | 人力/财务/库存/采购/销售/客服六大领域、`defineConnector`、OpenAPI 工具 + UI 生成、飞书/Gitea/PostgreSQL 视图连接器 | [连接器](docs/connectors.md) · [OpenAPI](docs/openapi-tools.md) |
| 审批与可靠性 | 条件工具审批（`approval.required`、确定性键、`reconcile`）、多级审批检查点、持久化运行、回执、`DshError`（26 个错误码）、恢复/回滚 | [工具审批](docs/tool-approval.md) · [持久化](docs/durable.md) |
| 多租户网关与治理 | `createTenantGateway` + `createHttpHandler`、OIDC/SSO、收件箱/任务、审计日志、预算/账本、配额、用量/OTel/Prometheus、PostgreSQL HA/Patroni | [HTTP](docs/http.md) · [租户网关](docs/tenant-gateway.md) · [架构](docs/architecture.md#中文架构概览) |
| **DSH 能力层** | `/capabilities`：原生只读 `web` + 出站 `notify` + 可选启用 P3 `memory`；温热 DSH worker 接入工具型 DSH 插件（冲突时确定性别名）+ 本地安装注册表/回滚（`plugins rollback`/`registry`/`history`）；策略 `dsh.capabilities.json`（allow/deny/approval）；审批写工具（`reviewer`/`reconcile`/`summary`）；文件/内存/PostgreSQL 策略存储 + 共享 PostgreSQL 配额 + 尽力而为审计；Studio 策略编辑器/审计/通知；官方预设（4 个清单验证 + 11 个仅文档）；连接器目录 + `connectors list`/`install`；P3 经审查 MCP 预设（3 个隔离验证/17 个未验证，仅文档） | [能力层](docs/capabilities.zh-CN.md) · [企业能力层设计](docs/enterprise-capability-design.md) · [能力包计划](docs/capability-packs-plan.md) |
| Studio | 企业控制台（连接器设计、模型网关/账本、队列/调度/Webhook、预算、评估）、员工工作台、企业/生产验收器、**Capabilities** 管理页（策略编辑器、能力审计、通知） | [Studio 包](docs/studio-package.zh-CN.md) · [Studio](docs/studio.zh-CN.md) |
| 客户端与接口 | TypeScript/Node.js、Go 1.22+、Python 3.10+ 进程内与 HTTP/SSE 客户端、零依赖浏览器客户端（`@yuhangwu97/dsh-app-client`，含 React/Vue/Vercel 适配器）、OpenAPI | [客户端兼容性](docs/client-compatibility.md) · [Go](clients/go/README.md) · [Python](clients/python/README.md) |
| CLI 与模板 | `dsh-app`（`doctor`、`add`、`plugins`、`capabilities`、`connectors`、`migrate`、`test`、`dev`、`console`、`verify`、`init`）+ 15 个项目模板 | [DSH](docs/dsh.md#中文说明) · [模板](examples/templates/README.md) |
| 测试与工程 | `scripted`、cassette 录制/回放（`cassetteModel`/`recordModel`/`replayModel`）、`expectToolCall`、`dsh-app test`、plugin-kit `test`/`report`/`badge`/`matrix`、5 层守卫与发布检查 | [测试](docs/testing.zh-CN.md) · [plugin-kit](docs/plugin-kit.zh-CN.md) · [架构](docs/architecture.md#中文架构概览) |
| 文档与站点 | 中英文文档站、9 篇深度文章、交互式演练/在线试跑、`llms.txt`、Agent 指南、0.12→1.0 迁移指南 | [中文站点](https://yuhangwu97.github.io/dsh-app-sdk/) · [Agent 指南](docs/agent-guide.zh-CN.md) · [迁移指南](docs/migration-0.12-to-1.0.md) |

## DSH 能力层

`@yuhangwu97/dsh-app-sdk/capabilities` 是连接企业应用与 DSH 生态的薄层：

- **原生能力包：** 只读 `web`（`web_search`/`web_fetch`；无密钥 DuckDuckGo 默认 + 可配置 provider；SSRF/allow-deny/重定向/内容类型/输出边界）、出站 `notify`（HMAC 签名 webhook + 飞书；无模型工具）、可选启用 P3 `memory`（`memory_remember`/`memory_search`/`memory_recall`/`memory_forget`；写操作需审批、读取默认启用；租户+用户 ACL；内存/文件存储，尚无 Postgres 存储；不静默采集，审计/错误不含记忆文本）。宿主/无 DSH 模式可用。
- **插件接入：** 复用 `dsh-app plugins install` 的固定版本/信任路径；只接入工具型 DSH 插件；未加入租户/应用 allowlist 前不暴露任何插件工具；插件代码只在温热的按租户 DSH worker 中运行（首次约 1.1–1.3 s，温热约 37–43 ms）；冲突工具获得确定性宿主别名（`<prefix>_<original>`、`_2` 后缀；原生 web 保留原名）；非法名称/不支持的 schema 仍失败关闭。本地安装注册表 `.dsh-plugins/registry.v1.json` + 快照（`.dsh-plugins/.rollback/<id>/<sha256>/{manifest.json,store/}`）支持显式 `dsh-app plugins rollback <id> [--dry-run] [--trust]`、`plugins registry`/`plugins history`（单层 previous 消费、无远端注册表/自动升级、无 tarball 完整性/GC）。
- **策略与写审批：** `dsh.capabilities.json` 的 allow/deny + 全局 `approval` 分类；运行时 `approval.reviewer`/`reconcile`/`summary`；`createApp` 审批流（挂起 → 审批人批准/拒绝 → 只执行一次/reconcile）。原生只读工具不能被审批分类；没有审批人的非原生审批工具保持阻止。
- **企业管控：** 文件/内存/PostgreSQL 策略存储（CAS、刷新 TTL、失败关闭）、共享 PostgreSQL 配额限流器（跨节点固定 60 s 窗口 + 并发租约；按节点内存后备）、尽力而为的能力审计事件（`invoke`/`deny`/`error`/`quota`），以及 Studio 仅管理员可见的 **Capabilities** 页面（策略编辑器、能力审计视图、通知测试/历史、provider/工具清单）。
- **生态目录：** 官方预设（`examples/dsh-plugins.json`：4 个清单验证 + 11 个仅文档；`tool-present` 因探针依赖主机路径而仅文档；晋升调查已完成——无候选合格）、连接器（`examples/dsh-connectors.json`：7 个 DSH profile 级 bundle；`dsh-app connectors list`/`install`）、P3 经审查 MCP 预设（`examples/mcp-presets.json`：20 条；隔离安装验证 3 个验证/17 个未验证，全部仅文档，不是验证承诺）。
- **CLI：** `dsh-app capabilities list|tools|call|enable|disable`、`dsh-app connectors list [term] [--json]`、`dsh-app connectors install <id|package> [--profile web] [--dry-run] [--trust]`（固定 `dsh plugin --profile web add` 命令；只有 `--trust` 才执行）、`dsh-app plugins rollback/registry/history`。

## 当前成熟度与边界

**优势：** 带回执与确定性键的审批写操作；持久化工作流与恢复/回滚；带审计/账本/配额与 PostgreSQL HA 的多租户网关；真正轻薄的 DSH 生态接入层（插件、连接器、预设）与确定性别名、企业策略/配额/审计；离线测试与 cassette 回放；Studio 控制台 + 能力治理。当前代码树：**203 个源文件 / 937 条内部导入 / 0 个分层违规**，**485 个打包文件**（约 841 KiB 打包），**723 个测试**全部通过。

**限制与剩余工作：** P3 已实现：**可选启用的原生记忆能力包**（`memory_remember`/`memory_search`/`memory_recall`/`memory_forget`；运行时 `memory?` 默认禁用；写操作内在审批、读取默认启用；租户+用户 ACL；内存/文件存储 4 MiB/0600/原子；尚无 Postgres 存储；不可信数据/不静默采集/审计不含记忆文本）、**本地插件安装注册表 + 回滚**（`plugins rollback`/`registry`/`history`；`.dsh-plugins/registry.v1.json` + 快照；单层 `previous` 消费；无远端注册表/自动升级/tarball 完整性/GC）、**P3 预设隔离安装验证**（3 个验证——`modlens`/`dsh-genui`/`next-ai-drawio`；7 个失败、3 个跳过、4 个 dry-run、1 个未找到、2 个不适用；17 个未验证；全部仅文档、不自动安装/接入应用运行时）。**剩余：** P3 预设更深入的安装/审查（桌面/OS/客户端），可选兄弟包拆分（已评估并推迟——保留核心 `./capabilities` 子路径），以及现有边界：写审批是全局宿主分类、无内置幂等键/下游事务且默认 `reconcile: null`；Studio 策略编辑器只写本地文件策略（原始 JSON；审计只覆盖 `capabilityNotify`/`capabilityPolicy`）；`dsh-app connectors install` 需要本地 DSH CLI；不实现 DSH UI/shell/fs/桌面/视觉；官方预设晋升已关闭（4 个清单验证 + 11 个仅文档）。**npm：** 核心 `@yuhangwu97/dsh-app-sdk@0.12.0` 已发布；Studio、plugin-kit 与浏览器客户端暂通过 GitHub Release 归档分发，等待首次 npm 发布；`main` 包含 Unreleased 变更（见 [CHANGELOG](CHANGELOG.md)）。

## 五行代码创建 Agent

`createAgent` 是 Layer 1 API：宿主自有指令与工具、单个模型、无网关。

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
const lookup = tool({ name: 'lookup_order', description: 'Get order status', input: z.object({ id: z.string() }), output: z.object({ status: z.string() }), authorize: (who, { id }) => who.tenant === 'local' && id === 'A41', execute: async () => ({ status: 'shipped' }) })
const agent = createAgent({ instructions: 'Answer using order data only.', tools: [lookup], requiredTools: ['lookup_order'], model: 'deepseek' })
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

`run()` 使用本地身份 `{ tenant: 'local', user: 'local' }`；服务中请把已验证会话作为第二个参数传入（`agent.run(input, who)`）并在 `authorize` 中校验。核心 SDK 支持 **Node.js 22+**；`scripted`/DeepSeek 模型与 DSH 插件（固定 DSH `0.3.0-rc.4`）需要 **Node.js `^24.22.3 || >=26.13.1`** 以及服务端 `DEEPSEEK_API_KEY`。从 `0.11.0` 或 `0.12.0` 升级？运行 `dsh-app migrate`；见[迁移指南](docs/migration-0.12-to-1.0.md)与 [Node.js 指南](docs/node-api.zh-CN.md)。

## 安装

核心 SDK `@yuhangwu97/dsh-app-sdk@0.12.0` 已在 npm 发布。Studio、plugin-kit 与浏览器客户端在首次 npm 发布前暂以版本化的 [GitHub Release 归档](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) 分发；归档保留相同的 npm 包名、版本与 import 路径；SHA-256 校验与离线安装见[分发指南](docs/distribution.md)。

| 包（均为 `0.12.0`） | 是什么 |
| --- | --- |
| `@yuhangwu97/dsh-app-sdk`（核心，本包） | Agent、工具、组合应用、知识、审批、网关 API、插件、能力层、试点与 `dsh-app` CLI |
| `@yuhangwu97/dsh-app-studio` | 控制台、租户/发布服务、连接器设计、模型网关/账本、队列/调度/Webhook、企业/生产验收器与员工工作台；`dsh-app console`、`verify --enterprise`、`verify --production`、`diagnose knowledge*` 与 `init enterprise` 需要它 |
| `@yuhangwu97/dsh-app-plugin-kit` | 面向插件作者与 CI 的 `dsh-plugin` CLI：`test`、`report`、`badge`、`matrix` |
| `@yuhangwu97/dsh-app-client` | 零依赖 Fetch/SSE 浏览器客户端，含 React、Vue 与 Vercel AI SDK 适配器 |

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

`dsh-app doctor --json` 报告 `nodeMinimum`（`>=22`）、`dshNodeMinimum`（`^24.22.3 || >=26.13.1`）与 DSH 可用性。核心 tarball 包含 `dist`、`examples/templates`、五份示例清单（`examples/plugins.json`、`examples/community-plugins.json`、`examples/dsh-plugins.json`、`examples/dsh-connectors.json`、`examples/mcp-presets.json`）、`examples/course.mjs`、`skills/dsh-app-sdk/SKILL.md`、`README.md`、`LICENSE` 与 `llms.txt`；文档、应用与其他示例在本[仓库](https://github.com/yuhangwu97/dsh-app-sdk)与[文档站](https://yuhangwu97.github.io/dsh-app-sdk/)中。详情：[Studio 包](docs/studio-package.zh-CN.md) · [Plugin kit](docs/plugin-kit.zh-CN.md) · [分发指南](docs/distribution.md)。

离线运行完整应用（模板自带 demo 与 scripted 模型；无需密钥或数据库）：

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase
```

`enterprise` 模板需要安装 Studio；见[模板](examples/templates/README.md)与[示例](examples/README.md)。

## 链接

- **开始构建：** [快速开始](docs/quickstart.zh-CN.md) · [能力层](docs/capabilities.zh-CN.md) · [给编码 Agent 的指南](docs/agent-guide.zh-CN.md) · [DSH 插件](docs/dsh.md#中文说明) · [插件开发](docs/plugin-development.md) · [HTTP 网关](docs/http.md)
- **运维：** [Studio 包](docs/studio-package.zh-CN.md) · [生产检查](docs/production.md) · [安全策略](SECURITY.md)
- **项目：** [完整中文指南](README.zh-CN.md) · [English long-form README](README.en.md) · [Changelog](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [MIT License](LICENSE)

[中文站点](https://yuhangwu97.github.io/dsh-app-sdk/) · [English website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [深度文章](https://yuhangwu97.github.io/dsh-app-sdk/articles/)
