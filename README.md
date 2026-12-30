<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<h3 align="center">企业级 AI Agent 应用与写操作护栏 SDK（基于 DeepSeek Harness）</h3>
<p align="center">让 Agent 查数据简单；让 Agent 下采购单、退款、调库存做到<strong>先鉴权、大额审批、幂等写入、断线对账、全程审计</strong>。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.15.0"><img src="https://img.shields.io/badge/npm-v0.15.0-0ea5e9?style=flat-square" alt="npm v0.15.0"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://img.shields.io/badge/Docs-GitHub%20Pages-6366f1?style=flat-square" alt="GitHub Pages"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Node-%3E%3D22%20(Host)%20%7C%2024.22.3%2B%20(DSH)-10b981?style=flat-square" alt="Node.js">
</p>

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/">官网与在线演练</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/knowledge-preview/">统一知识库开发预览</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/#promo">观看产品视频（3 分 36 秒）</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文完整指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md">English</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md">30 分钟接 ERP</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/#promo"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/promo-poster.png" width="100%" alt="点击观看产品介绍视频（1080p · 03:36）"></a>
</p>
<p align="center"><em><a href="https://yuhangwu97.github.io/dsh-app-sdk/#promo">点击封面在 GitHub Pages 播放 1080p 产品介绍视频（03:36）</a>：完整拆解三层宿主桥接架构、写操作护栏、断线对账与 6 个 npm 包。</em></p>

---

## 为什么需要写操作护栏

让大模型查数据很容易，**让 Agent 操作真实业务系统很难**：请求会重试、审批要等人、网络会在提交后断开，事后谁也说不清“到底写没写进去”。

DSH App SDK 夹在模型与业务系统之间，把“写”这条高风险路径做进框架底层（同时提供不依赖 DSH 的独立护栏包 `@yuhangwu97/dsh-app-guardrails`）：

| 当 Agent… | SDK 会… |
| --- | --- |
| 调用写工具 | 先用 `authorize(who, input)` 校验**是谁**在发起，不通过直接拒绝 |
| 发起高风险或超阈值写入 | **挂起运行**保存检查点，等待另一名审批人决策（SoD 职责分离） |
| 重复发起同一笔写入 | 用业务主键推导隔离的**幂等键**（`idempotencyKey`）。下游使用同一键去重并原子保存写入回执 |
| 写入成功但回包丢失 | 查询回执进行 **`reconcile` 对账**，绝不盲目重试 |
| 运行结束 | 返回每笔已完成写入的**回执**与无敏感字段的**审计记录** |

> 本项目为独立开源项目，与 DeepSeek 官方无隶属或背书关系。

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/chat-approval-form.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/chat-approval-form.png" width="100%" alt="DSH Workspace 对话驱动采购审批表单"></a>
</p>
<p align="center"><em>统一 DSH Workspace（Studio + 工作台合一）：对话发起采购/退款/调拨申请时自动触发写护栏并在对话内弹出可编辑审批表单，审核后按幂等键写入一次并同步至审批收件箱。</em></p>

---

## 3 分钟离线看效果

补货 Agent 场景：东仓缺 8 件，Agent 核对西仓库存、报价和预算，经采购、财务两级审批后生成 `PO-001`。**默认宿主模式纯离线运行，只需 Node.js 22+（无需 DSH 运行时、API Key 或数据库）**：

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.15.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase      # 采购 + 财务两级审批 → 生成 PO-001
npm start -- lost-reply    # 调拨已提交但回包丢失 → SDK 查询回执对账（只写 1 次）
```

> 希望直接体验「采购审批 + 飞书通知」ERP 落地模板？运行 `npx --package=@yuhangwu97/dsh-app-sdk@0.15.0 dsh-app init procurement-feishu ./erp-agent`，详见 [30 分钟接入你的 ERP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md)。

---

## 核心用法

### 1. 用 `createApp` 保护一个写工具

```js
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

const refund = tool({
  name: 'refund',
  description: '按指定订单版本申请退款',
  input: z.object({ id: z.string(), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),

  authorize: (who, { id }) => who.tenant === 'shop' && ownsOrder(who.user, id),

  approval: {
    required: ({ amountCents }) => amountCents > 5000, // 小额直行，大额挂起人审
    summary: ({ id, amountCents }) => `退款 ${id}：${amountCents / 100} 元`,
    reviewer: (who, _input, review) => who.user !== review.owner.user && isManager(who),
    reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    idempotencyKey: ({ id, revision }) => `${id}:r${revision}`,
  },

  async execute(input, { checkAccess, idempotencyKey }) {
    await checkAccess() // 执行前再次核验权限（防 TOCTOU）
    return refundService.apply(input, { idempotencyKey })
  },
})

const app = await createApp({
  tenant: 'shop',
  authenticate: (session) => sessions.get(session) ?? null,
  model: 'deepseek',
  tools: [refund],
  approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() },
})

const run = await app.run(customerSession, '请给订单 A41 退款')
// → { status: 'pending_approval', runId, approval: { tool: 'refund', message: '退款 A41：200 元' } }

await app.resume(managerSession, run.runId, { decision: 'approve' })
// → { runId, status: 'completed' }
```

同一个 `app` 可通过 `app.handler` 直接挂到 HTTP/SSE；四条路径（`auto`、`approve`、`reject`、`lost-reply`）均可离线运行，见 [`examples/tool-approval.mjs`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs)。

### 2. 只用独立写护栏包（不绑定 SDK / 不依赖 DSH）

如果你已经在使用 Vercel AI SDK、LangGraph、Mastra、Dify 或 MCP，可以直接接入独立的 `@yuhangwu97/dsh-app-guardrails`（含护栏内核、MCP 审批代理、HTTP Sidecar/OpenAPI 与 Write-Safe 自检）：

```sh
npm install --save-exact @yuhangwu97/dsh-app-guardrails@0.15.0
```

详见[护栏包指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md)与 [Write-Safe 自检规范](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-safe-conformance.md)。

---

## 6 个 `0.15.0` npm 包与环境要求

全部 6 个包均已发布至 npm（同时在 [GitHub Release v0.15.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.15.0) 提供离线 tarball 与 `SHA256SUMS`）：

| 包 | 定位与内容 | 安装命令 |
| --- | --- | --- |
| **`@yuhangwu97/dsh-app-sdk`** | 核心 SDK：`createAgent`、`createApp`、写审批、工作流/Saga、知识库、连接器、网关、`/capabilities`、`/testing` 与 `dsh-app` CLI（18 个根导出；核心包 ≤30 MiB） | `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.15.0` |
| **`@yuhangwu97/dsh-app-guardrails`** | 独立写护栏内核、MCP 审批代理、HTTP Sidecar/OpenAPI、Write-Safe 自检与框架适配（不依赖核心 SDK / DSH） | `npm install --save-exact @yuhangwu97/dsh-app-guardrails@0.15.0` |
| **`@yuhangwu97/dsh-app-studio`** | 统一 DSH Workspace（Studio 控制台 + 对话审批工作台）、企业/生产验收器与能力策略管理 | `npm install --save-exact @yuhangwu97/dsh-app-studio@0.15.0` |
| **`@yuhangwu97/dsh-app-runtime-dsh`** | 可选 DSH 运行时包：固定 8 个 `@deepseek-ai/*@0.3.0-rc.4` 依赖，供 DSH 模式、DSH 插件与能力 worker 使用（总预算 ≤750 MiB） | `npm install --save-exact @yuhangwu97/dsh-app-runtime-dsh@0.15.0` |
| **`@yuhangwu97/dsh-app-plugin-kit`** | 面向插件作者与 CI 的 `dsh-plugin` CLI（`test` / `report` / `badge` / `matrix`） | `npm install --save-dev --save-exact @yuhangwu97/dsh-app-plugin-kit@0.15.0` |
| **`@yuhangwu97/dsh-app-client`** | 零运行时依赖浏览器 Fetch/SSE 客户端与 React / Vue / Vercel AI SDK 适配器（核心 `/client` 与 `/vercel` 同步再导出） | `npm install --save-exact @yuhangwu97/dsh-app-client@0.15.0` |

| 运行模式 | Node.js 要求 | 说明 |
| --- | --- | --- |
| **宿主模式（推荐默认）** | `>=22` | 无需安装 DSH 运行时，支持 `createAgent`、`createApp`、写审批、工作流、网关与护栏包 |
| **DSH 运行时模式** | `^24.22.3 \|\| >=26.13.1` | 需安装 `@yuhangwu97/dsh-app-runtime-dsh`（固定 `@deepseek-ai/*@0.3.0-rc.4`），用于原生 DSH 插件与模型 |

运行 `npx dsh-app doctor` 可查看当前环境支持的模式。

---

## 能力全景

| 领域 | 核心能力 | 文档入口 |
| --- | --- | --- |
| **写操作安全与审批** | 条件审批、业务幂等键、原子 CAS 检查点、断线 `reconcile`、独立护栏内核 + MCP 审批代理、审批收件箱 | [工具审批](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md) · [护栏包](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) |
| **编排、网关与协议** | `createApp`、持久化 `workflow()` / `Saga`、多租户网关、OIDC/SSO、OpenAI 兼容端点、A2A & MCP Server、Edge/Serverless | [组合应用](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.md) · [Edge](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/edge-serverless.md) · [A2A/MCP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/a2a-mcp-server.md) |
| **知识、连接器与 DSH 能力** | 引用校验、PostgreSQL `FORCE RLS` + `pgvector`、Dify/RAGFlow、`defineConnector`/OpenAPI、`/capabilities` 策略与配额 | [知识 API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.zh-CN.md) · [连接器](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors.md) · [能力层](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.zh-CN.md) |
| **可观测、Eval 与离线测试** | `scripted` 与 `cassetteModel` 录制/无 Key 回放、`eval` 基准测试、Trace 时间线与成本归因、OTel/Prometheus | [测试](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.zh-CN.md) · [Eval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/eval.md) · [Trace](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/trace-observability.md) |
| **统一 Workspace 与多端** | Studio 合一前端（对话审批表单 + 收件箱）、React/Vue/UI Kit、纯标准库 Go 1.22+ 与 Python 3.10+ 客户端 | [Studio 包](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.zh-CN.md) · [UI SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/ui-sdk.md) · [客户端](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md) |

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/studio-approvals.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/studio-approvals.png" width="100%" alt="DSH Workspace 审批收件箱与写操作护栏检查器"></a>
</p>
<p align="center"><em>DSH Workspace 审批收件箱与写操作护栏检查器（<code>@yuhangwu97/dsh-app-studio</code>）：集中核验 <code>authorize</code>、SoD 双人复核、幂等键、三步审批链路与 CAS 回执对账（<a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/enterprise-workbench.png">企业知识检索视图截图</a>）。</em></p>

---

## 文档导航与项目边界

* **常用指南**：[中文完整开发指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [English Guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [0.14.0 特性明细与验证边界](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md) · [模板收敛与目录](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) · [文档总索引](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md)
* **安全与合规**：[威胁模型](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/threat-model.md) · [合规映射（自评）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/compliance.md) · [审计报告样例](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit-report-sample.md) · [安装体积预算](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/size-budget.zh-CN.md)
* **版本说明（pre-1.0）**：
  * 核心写护栏与工作流具备完整离线确定性测试（`1010+` 用例通过）；部分扩展模块（11 个厂商写入 recipe 骨架、SIEM/OPA/SCIM/Edge 适配等）为离线/结构验证，尚未针对真实第三方厂商生产 API 线上验收，详见 [unreleased.md](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md)。
  * 旧版 `0.12.0` 曾内嵌 DSH `0.2.2-rc.5`；从 `0.13.0` 起核心包不再默认安装 DSH 运行时，升级说明见 [0.12 → 0.13 迁移指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-0.13.md)（`dsh-app migrate`）。
  * 目前处于早期开放设计伙伴阶段（0 个已确认外部伙伴），欢迎提 [Issue](https://github.com/yuhangwu97/dsh-app-sdk/issues) 或查看[设计伙伴计划](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md)。

## 许可证

[MIT](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)
