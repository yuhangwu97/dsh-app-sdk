<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK — 基于 DeepSeek Harness 的零信任企业级 AI Agent 运行时与多语言网关">
</p>

<h2 align="center">基于 DeepSeek Harness 的零信任企业级 AI Agent 运行时与多语言网关</h2>

<p align="center">
  <em>Zero-Trust Enterprise AI Agent Runtime &amp; Multi-Language Gateway on DeepSeek Harness</em>
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml"><img src="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml/badge.svg" alt="CI SDK Tests"></a>
  <a href="docs/architecture.md"><img src="https://img.shields.io/badge/Architecture-5_Layers_%C2%B7_0_Cycles-10b981?style=flat-square" alt="5-Layer Architecture · 0 Cycles"></a>
  <a href=".github/workflows/sdk.yml"><img src="https://img.shields.io/badge/Tests-398_Passing-0ea5e9?style=flat-square" alt="398 Tests Passing"></a>
  <a href="#多语言技术栈与网关"><img src="https://img.shields.io/badge/SDKs-TS_%C2%B7_Go_%C2%B7_Python_%C2%B7_Java_17-0f766e?style=flat-square" alt="TypeScript · Go · Python · Java 17"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11"><img src="https://img.shields.io/badge/Preview-v0.1.0--dev.11-f59e0b?style=flat-square" alt="Preview v0.1.0-dev.11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.en.md"><strong>English</strong></a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/">官网</a> ·
  <a href="#30-秒体验核心差异">快速开始</a> ·
  <a href="docs/architecture.md">架构设计</a> ·
  <a href="SECURITY.md">安全模型</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/docs/enterprise-guide/">企业接入</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/">在线预览 ↗</a>
</p>

---

**DSH App SDK** 将 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 接入你已有的企业业务系统。Agent 可以用员工或客户的真实身份检索知识、调用业务 API、发起人工审批；**模型密钥、数据可见范围和写入确认始终由宿主应用牢牢掌控**。

- **密钥零暴露**：子进程运行精简版 DSH（默认禁用 Shell 与文件系统内置工具），通过宿主本地回环代理访问模型与业务工具，绝不触碰真实 API 密钥或数据库凭据。
- **复用已有资产**：直接接入 Dify、RAGFlow、PostgreSQL、MCP Server、Agent Skills 与 15,522 条社区 DSH 插件索引，无需推翻现有架构。
- **一套网关，四种语言**：TypeScript / Node.js 进程内嵌入，Go、Python、Java 17（Spring Boot Starter）及任意 OpenAPI 3.1 服务共享同一个多租户网关。

> **在线体验**　[多语言插件示例](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/) · [可视化工作流导出](https://yuhangwu97.github.io/dsh-app-sdk/preview/workflow/) · [企业应用模板](https://yuhangwu97.github.io/dsh-app-sdk/preview/templates/) · [批量插件检测](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/) · [企业验收中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/acceptance/) · [私有化部署](https://yuhangwu97.github.io/dsh-app-sdk/preview/deploy/)

## 30 秒体验核心差异

下面的 15 行 TypeScript 代码展示了 DSH App SDK 与普通 Agent 封装的本质区别：工具在**宿主侧**强制执行业务鉴权与严格 Zod 输入/输出裁剪（隐私字段不会泄漏给模型运行时），同一套定义既可直接切换 DeepSeek / OpenAI 兼容模型，也能用脚本模型在本地离线验证。

```ts
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookupOrder = tool({
  name: 'lookup_order',
  description: '查询当前客户订单签收后的天数。',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ daysSinceDelivery: z.number().int().nonnegative() }),
  authorize: (p, { id }) => p.tenant === 'shop' && isOrderOwner(p.user, id),
  execute: ({ id }) => findOrder(id), // Zod 自动裁剪未声明的内部字段，再返回给 DSH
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

## 为什么选择 DSH App SDK

| 企业生产痛点 | 常见 Agent 框架 | DSH App SDK |
| --- | --- | --- |
| **密钥与运行时隔离** | 模型密钥、数据库凭据与工具逻辑混在同一进程与环境变量中 | **宿主-子进程硬边界**：子进程禁用 `persistent-bash` / `tool-fs` 等内置工具，通过单次运行 UUID 回环代理调用模型与 `/invoke` |
| **执行中途撤权（TOCTOU）** | 仅在入口鉴权一次，检索或长推理期间员工离职/令牌撤销无法中断 | **多点重验**：每次模型调用前、工具执行前、引用重载前均触发 `checkAccess()` 与 OAuth 自省校验 |
| **多租户数据库隔离** | 依赖应用层手写 `WHERE tenant_id = ?`，容易漏条件导致跨租户泄漏 | **PostgreSQL `FORCE ROW LEVEL SECURITY`**，配合按用途拆分的低权限数据库登录角色强制隔离 |
| **非幂等审批与写入恢复** | 审批后调用下游超时即盲目重试，易造成重复打款或重复写单 | **持久化检查点 + 回执对账**：恢复前先核对下游回执或服务端批次进度，绝不盲目重试不确定写入 |
| **长期演进与架构腐化** | 模块互相引用、循环依赖蔓延，核心运行时难以独立测试 | **严格 5 层单向架构**（`L0 contracts` → `L4 tooling`），89 个模块、`0` 循环依赖，由 CI `npm run check:layers` 强制把关 |

## 零信任安全边界与多语言网关

<p align="center">
  <img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK 零信任宿主安全边界、隔离子进程运行时与多语言网关架构图">
</p>

所有外部业务服务（TypeScript、Go、Python、Java 17）仅向网关传递业务登录会话，不持有模型密钥。Node.js 宿主统一负责身份映射、租户与操作授权、知识库权限过滤、预算配额和审计日志；DeepSeek Harness 作为受控子进程运行，仅能访问宿主显式声明的 `business-tools` 与已核验工具清单的插件。详见 [安全策略与威胁模型](SECURITY.md) · [可观测性与健康探针](docs/observability.md)。

## 5 层严格单向架构

<p align="center">
  <img src="docs/assets/layers-architecture.svg" width="100%" alt="DSH App SDK 5 层严格单向依赖架构图：89 个模块、376 条内部依赖、0 循环依赖">
</p>

`src/` 下仅允许 4 个根入口（`index.ts`、`testing.ts`、`native.ts`、`cli.ts`）与 8 个分层目录，所有依赖严格自上而下：`L2` 三大领域支柱（`orchestration` / `knowledge` / `connectors`）彼此零横向依赖，`L3` 仅允许 `gateway → governance` 单向依赖。每次 PR 均通过 `npm run check:layers` 自动校验。详见 [架构设计与 ADR](docs/architecture.md)。

## 1 分钟本地跑通（无需模型密钥）

> 客户问「订单 A41 还能退货吗？」系统并行检索退货政策、查询客户订单并用插件计算剩余天数，最终汇总成带政策原文版本号的核对草稿。

<a href="examples/service-team.mjs">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/returns-zh-mobile.svg">
    <img width="100%" alt="订单 A41 的客服工作流。并行检索退货政策、查询订单并用插件计算剩余天数，汇总成带引用的草稿。" src="docs/assets/returns-zh.svg">
  </picture>
</a>

**[GitHub 预览版 v0.1.0-dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)** · [Node.js 安装包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) · [SHA-256](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) · npm 待发布。

使用 **Node.js 24.9+** 从固定标签运行完整售后示例（使用合成订单与脚本模型，无需模型密钥）：

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts
npm run demo:support
```

运行后会输出剩余 **4 天**、引用 `returns#p1` 第 `1` 版，以及每个 DAG 节点的耗时、重试次数和执行状态。编排逻辑直接写在你的业务代码中（[查看完整源码](examples/service-team.mjs)）：

```ts
const flow = dag({ concurrency: 2 })
  .node('policy', [], ({ signal }) =>
    gateway.ask(session, 'returns', '退货期限是多久？', signal))
  .node('delivery', [], ({ signal }) =>
    gateway.chat(session, thread, '这笔订单还剩几天？', signal))
  .node('draft', ['policy', 'delivery'], ({ deps }) => ({
    text: deps.policy.answer + ' ' + deps.delivery.text,
    citations: deps.policy.citations,
  }))
```

### 在已有项目中安装并启动企业控制台

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

打开终端打印的本机地址，即可用演示账号体验成员权限、应用预算、人工审批、审计日志与报告导入（按 `Ctrl+C` 停止）。运行以下命令生成企业检查报告、跑通九个行业试点或核查六项生产就绪证据：

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app verify --production --output production-01   # 无真实环境配置时六项均为待验，退出码 1
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

[安装与版本说明](docs/distribution.md#中文说明) · [企业管理控制台](docs/console.md) · [六项生产验收](docs/production.md) · [严格验收](docs/verification.md#中文指南) · [组织权限](docs/organization.md) · [预算与路由](docs/budget.md) · [审计](docs/audit.md) · [知识治理](docs/governance.md)

## 多语言技术栈与网关

| 语言 / 接入方式 | 适用能力 | 开发入口与示例 |
| --- | --- | --- |
| **TypeScript / Node.js** | 进程内创建 Agent、注册业务工具、连接知识库、编排 DAG 与持久化审批流 | [Node.js SDK 文档](docs/node-api.zh-CN.md) · [应用模板](examples/templates/README.md) |
| **Go** | 类型化步骤与条件分支编排、文档写入、Context 取消与 SSE 进度流 | [Go SDK](clients/go/README.md) · [工作流示例](clients/go/examples/workflow/main.go) |
| **Python** | 知识库同步与权限检索、条件编排、SSE 流式进度接收 | [Python SDK](clients/python/README.md) · [工作流示例](clients/python/examples/workflow.py) |
| **Java 17 / Spring Boot** | 通过 Spring Boot Starter 注入网关客户端，按请求绑定业务会话 | [Java SDK](clients/java/README.md) · [Spring 示例](clients/java/examples/support) |
| **HTTP / OpenAPI 3.1** | 任意语言直连 [HTTP 网关](docs/http.md#中文说明)，模型密钥与插件完全留在服务端 | [OpenAPI 3.1 规范](docs/openapi.json) · [可观测性探针](docs/observability.md) |

## 接入已有资产与开箱即用模板

### 1. 已有企业资产集成

| 已有资产 | 接入能力 | 文档与入口 |
| --- | --- | --- |
| **Dify / RAGFlow / 本地文档** | 按租户与用户权限检索，保留文档 ID、片段来源与内容版本号，支持增量批次同步 | [RAG 接入](docs/rag.md#中文说明) · [文档导入](docs/documents.md#中文指南) · [批次同步](docs/sync.md) |
| **企业业务 API / MCP Server** | 精确控制模型可见工具清单，调用前校验订单与业务权限，严格 Zod 输出裁剪 | [业务工具](docs/node-api.zh-CN.md) · [MCP 工具](docs/mcp.md#中文说明) · [连接器](docs/connectors.md) |
| **团队规范（Agent Skills）** | 按需列出名称与简介，仅注入宿主选中的技能正文，不额外授予任何系统权限 | [Agent Skills](docs/skills.md#中文说明) · [客服 Skill 示例](examples/skills/returns/SKILL.md) |
| **社区与内部 DSH 插件** | 搜索 npm 与 GitHub，锁定版本或提交号并写入 `plugins.json`，隔离依赖树 | [社区插件接入](docs/community.md#中文说明) · [原生 DSH 入口](docs/dsh.md#中文说明) |
| **答案规则校验与审批恢复** | 用业务代码核对计算结论（如住宿上限 400 元、实付 350 元拦截 400 元）；超时先查回执再续跑 | [答案校验](docs/answer-validation.md#中文说明) · [人工审批](docs/checkpoint.md) · [持久化恢复](docs/durable.md) |

### 2. 四套独立应用模板

在已安装 SDK 的项目中执行 `npx --no-install dsh-app init <模板> <目录>`（源码构建仓库使用 `node dist/cli.js init`），默认离线可运行：

| 模板 | 适用场景 | 预置能力与改造入口 | 源码 |
| --- | --- | --- | --- |
| **`knowledge`** | 企业知识助手 | 按用户权限检索 Markdown / Dify / RAGFlow，返回原文引用与版本号 | [knowledge.mjs](examples/templates/knowledge.mjs) |
| **`support`** | 智能客服 | 串联订单业务 API、MCP 工具与退货 Skill，由业务代码判定资格 | [support.mjs](examples/templates/support.mjs) |
| **`approval`** | 审批助手 | 集成人工审批检查点与持久化工作流，仅在批准并通过回执对账后写入 | [approval.mjs](examples/templates/approval.mjs) |
| **`general`** | 自定义 Agent | 自由组合模型、Skills 与固定版本 DSH 插件，保留你的业务入口 | [general.mjs](examples/templates/general.mjs) |

### 3. 搜索并调用 DSH 社区插件

下载计算器多语言示例：[Go](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=go#dsh-calc-tool%400.1.0) · [Python](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=python#dsh-calc-tool%400.1.0) · [Java](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=java#dsh-calc-tool%400.1.0) · [Node.js](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=node#dsh-calc-tool%400.1.0)，或在已有项目中直接搜索、审查后再启用 `--trust`（`--trust` 会执行第三方代码）：

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
# 审查 https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0 源码与依赖后再执行：
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

<details>
<summary><strong>查看离线插件市场与实测范围</strong> · 15,522 条社区记录可本地检索</summary>

<br>

![离线市场支持按来源、分类和验证结果筛选，查看版本和复制安装命令](docs/assets/plugins-zh.png)

本版 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 快照包含 15,322 条可生成安装命令的记录与 200 条浏览记录。**收录不代表兼容性或安全认证**。

- [下载离线插件市场](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html) · [GitHub 仓库与内网索引](docs/community.md#中文说明) · [Node.js 代码嵌入](docs/community.md#embed-in-a-nodejs-application)
- [2026-12-13 社区调用记录](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json)：覆盖 3 个 npm 插件与 1 个 GitHub 插件，清理恢复后发现 7 个工具并核对 4 次真实调用。
- [内置目录报告](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json)：覆盖 6 款固定版本的单独与组合测试；需桌面界面或特殊服务的插件请参考 [原生 DSH 接入](docs/dsh.md#中文说明)。

</details>

## 实测边界与诚实说明

我们坚持**不夸大未验证项**，明确区分「已自动化验证」与「需在你的目标环境联调」的边界：

- **已通过自动化验证**：`npm run check:layers`（89 模块、376 条内部依赖、0 循环依赖、0 分层违规）；`npm test`（398 项测试通过）；`npm run test:pack`（打包安装、CLI、5 套模板与 20 个示例验证）；PostgreSQL `FORCE RLS` 双集群隔离测试（28 项）；本地 OAuth 授权服务器与模拟目录的检索中途撤权验证（提交 `26422d4`，[验证记录](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json)）；双网关 360 秒低负载角色令牌检查（5,368 次授权读取、拒绝 270 次跨租户读取）；双容器 Docker Compose 同编号文档隔离与令牌轮换测试（无外网 + 脚本模型）。
- **尚未发布或仍需目标环境实测**：npm 公共包待发布（当前提供 GitHub Preview `v0.1.0-dev.11` TGZ 与 SHA-256）；员工单点登录（SSO）、真实 Dify / RAGFlow 服务（配置后运行 `npm run test:rag:live`）、官方 DeepSeek 付费接口（配置服务端密钥后运行 `npm run test:official`，可能产生费用）仍需在你的基础设施完成联调；接入互不信任的第三方插件前，仍须落实容器/OS 级隔离、出口网络策略与恢复演练。

| 上线前验证目标 | 操作方式 |
| --- | --- |
| [复用工作流到四语言](https://yuhangwu97.github.io/dsh-app-sdk/preview/workflow/) | 试跑并导出 Node.js、Go、Python 或 Java 项目，解压执行 `npm run quickstart` |
| [批量检测插件清单](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/) | 下载检测包并执行 `npm ci --ignore-scripts && npm start` 预演，审查固定版本后再运行第三方代码（[CI 检测](.github/workflows/plugin-batch.yml)） |
| [验证双租户私有化隔离](https://yuhangwu97.github.io/dsh-app-sdk/preview/deploy/) | 用 Docker Compose 启动双租户试点，验证同名文档隔离、跨租户拒绝与只读权限（[部署手册](docs/enterprise.md#中文说明)） |

## 社区、治理与参考文档

| 文档 | 说明 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 5 层架构规范、模块地图与核心工程 ADR |
| [SECURITY.md](SECURITY.md) | 安全策略、威胁模型边界与私密漏洞披露流程 |
| [docs/observability.md](docs/observability.md) | HTTP 健康探针（`/healthz`、`/readyz`）、`/metrics`、OpenTelemetry 与 Prometheus 接入 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发环境、分层校验、安全不变量与 PR 检查清单 |
| [CHANGELOG.md](CHANGELOG.md) | 版本演进记录与开发预览变更说明 |
| [docs/live-evaluation.md](docs/live-evaluation.md) · [docs/production-checks.md](docs/production-checks.md) | 真实模型评测、负载与恢复实测记录 |

---

<p align="center">
  <strong>独立开源项目</strong> · <a href="LICENSE">MIT License</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/#downloads">下载开发预览版</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="README.en.md">English README</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/issues">反馈问题</a>
</p>
