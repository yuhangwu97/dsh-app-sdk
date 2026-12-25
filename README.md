<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<h3 align="center">企业级 AI Agent 应用与写操作护栏 SDK（基于 DeepSeek Harness）：让 Agent 查数据简单，让 Agent 下单、退款、调库存做到先鉴权、大额审批、幂等写入、断线对账、全程审计。</h3>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.13.0"><img src="https://img.shields.io/badge/npm-v0.13.0-0ea5e9?style=flat-square" alt="npm v0.13.0"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/status-pre--1.0-f59e0b?style=flat-square" alt="pre-1.0">
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/">官网</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md">30 分钟接入 ERP</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md">审批指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文完整指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">更新日志</a>
</p>

---

让大模型查数据很容易，**让 Agent 下采购单、退款、调库存很难**：请求会重试、审批要等人、网络会在提交后断开，事后谁也说不清“到底写没写进去”。

DSH App SDK 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 TypeScript SDK，夹在模型和业务系统之间，专门管“写”这条路径：

| 当 Agent… | SDK 会… |
| --- | --- |
| 调用写工具 | 先用 `authorize` 校验**是谁**在发起，不通过就什么都不执行 |
| 发起超过阈值的写操作 | **挂起运行**，等另一个人审批；进程重启后审批状态仍在 |
| 重复发起同一笔写入 | 给业务服务同一个**幂等键**，保证只写一次 |
| 写入成功但回包丢了 | 按回执**对账**，而不是再提交一次 |
| 运行结束 | 返回每笔已完成写入的**回执**，每个决策都有审计记录 |

> 本项目为独立开源项目，与 DeepSeek 官方无隶属或背书关系。

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/chat-approval-form.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/chat-approval-form.png" width="100%" alt="DSH Workspace 对话驱动采购审批表单：聊天发起采购诉求后自动挂起写操作并在对话流内弹出可编辑审批表单，支持修订字段、审批通过/驳回并与左侧审批收件箱实时联动"></a>
</p>
<p align="center"><em>统一 DSH Workspace（基于 DeepSeek Harness <code>AppFrame</code>，Studio 与工作台合一、本地免密直进）：在对话中直接发起采购/退款/调拨申请，模型触发写护栏并原地弹出可编辑审批表单，审核后按幂等键写入一次并同步至审批收件箱。真实 UI，实测接入 DeepSeek。</em></p>

## 3 分钟看效果

补货 Agent 场景：东仓缺 8 件，Agent 核对西仓库存、报价和预算，经采购、财务两级审批后下单。**默认宿主模式离线运行，只需 Node.js 22+（无需 DSH 运行时、API Key 或数据库）**：

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.13.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase      # 采购 + 财务两级审批 → 生成 PO-001
npm start -- lost-reply    # 调拨已提交但回包丢失 → SDK 对账
```

`lost-reply` 跑完的台账如下：调拨**只写了一次**，SDK 通过**查询回执**确认结果，没有盲目重试：

```text
业务台账 { EAST: 10, WEST: 12, purchase: null, writeCalls: 1, receiptQueries: 1 }
```

场景详解见[补货指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.md)；如果希望直接接采购审批 + 飞书通知，见[30 分钟接入你的 ERP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md)。

## 核心用法：一个写工具

```js
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

const refund = tool({
  name: 'refund',
  description: '按指定订单版本申请退款',
  input: z.object({ id: z.string(), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),

  // 1. 谁可以发起？
  authorize: (who, { id }) => who.tenant === 'shop' && ownsOrder(who.user, id),

  approval: {
    // 2. 小额直接执行，大额等人审批
    required: ({ amountCents }) => amountCents > 5000,
    summary: ({ id, amountCents }) => `退款 ${id}：${amountCents / 100} 元`,
    // 3. 谁可以审批？不能是申请人自己
    reviewer: (who, _input, review) => who.user !== review.owner.user && isManager(who),
    // 4. 回包丢失时查回执，而不是重新写入
    reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    // 5. 直接写入场景传入业务主键，由 SDK 哈希为隔离的幂等键
    idempotencyKey: ({ id, revision }) => `${id}:r${revision}`,
  },

  // 6. 业务服务按幂等键只写一次，并以同一个键保存回执
  async execute(input, { checkAccess, idempotencyKey }) {
    await checkAccess()
    return refundService.apply(input, { idempotencyKey })
  },
})

const app = await createApp({
  tenant: 'shop',
  authenticate: (session) => sessions.get(session) ?? null, // → { tenant, user } | null
  model: 'deepseek',                                         // 服务端读取 DEEPSEEK_API_KEY
  tools: [refund],
  approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() },
})

const run = await app.run(customerSession, '请给订单 A41 退款')
// → { status: 'pending_approval', runId, approval: { tool: 'refund', message: '退款 A41：200 元' } }

await app.resume(managerSession, run.runId, { decision: 'approve' })
// → { runId, status: 'completed' }
```

`ownsOrder`、`isManager`、`sessions`、`receipts`、`refundService` 是你自己的业务代码。同一个 `app` 也可以通过 `app.handler` 直接挂到 HTTP/SSE。四条路径（`auto`、`approve`、`reject`、`lost-reply`）均可离线运行，见 [`examples/tool-approval.mjs`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs)。

## 一次写入怎么走

```text
模型请求调用工具
  └─ authorize(who, input) ─── 拒绝 ──▶ 不执行
       └─ approval.required(input)?
            ├─ 否 ──▶ execute(input, { idempotencyKey }) ──▶ 回执
            └─ 是 ──▶ 运行挂起（保存检查点）──▶ status: pending_approval
                        └─ resume(审批人, 决定)
                             ├─ 驳回 ──▶ 关闭，不执行
                             └─ 批准 ──▶ 只执行一次 ──▶ 回执
                                          └─ 回包丢失？──▶ reconcile ──▶ 回执
```

职责边界：

- **SDK 保证**：仅在 `authorize` 通过（需审批时还须另一名审批人批准）后执行写入；检查点以原子 CAS 持久化，进程重启后审批状态仍在；中断的写入只走 `reconcile` 对账，不自动重试。
- **业务服务负责**：在**同一个事务**里完成写入并按 `idempotencyKey` 保存回执。SDK 无法把本身不幂等的下游接口变成幂等。
- **直接写入建议提供 `approval.idempotencyKey`**（如订单号/报价单号），由 SDK 按租户、作用域与工具哈希隔离；省略时按参数推导并在开发环境发出提醒。规则细节见[工具审批](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md) · [审批检查点](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/checkpoint.zh-CN.md) · [持久化运行](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) · [审计](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit.md) · [错误码](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.zh-CN.md)。

## 安装与环境要求

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.13.0
```

### 环境要求

| 模式 | Node.js | 说明 |
| --- | --- | --- |
| **宿主模式**（自带模型适配，不启动 DSH 运行时） | `>=22` | 核心包仅约 ≤30 MiB（实测 29.4 MiB），支持 `createAgent`、写工具审批、工作流与网关 |
| **DSH 模式**（`model: 'deepseek'`、`scripted()`、DSH 插件与能力 worker） | `^24.22.3 \|\| >=26.13.1` | 需额外安装 `@yuhangwu97/dsh-app-runtime-dsh`（固定 `@deepseek-ai/*@0.3.0-rc.4`；DSH 模式总预算 ≤750 MiB） |

运行 `npx dsh-app doctor` 可查看当前环境支持的模式。

## 能力地图

写审批与回执对账是核心；围绕它们，SDK 按需提供企业 Agent 上生产所需的其他模块（核心根入口保持 18 个运行时导出，其余按子路径或独立包引入）：

- **独立写护栏包（不依赖 DSH）**：`@yuhangwu97/dsh-app-guardrails` 提供框架无关护栏内核、MCP 审批代理、HTTP Sidecar/OpenAPI、Write-Safe 自检及 Vercel AI SDK / LangGraph 适配（[护栏包指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) · [Write-Safe 自检](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-safe-conformance.md)）
- **Agent 与组合应用**：`createAgent`、`createApp`、流式输出、Zod 结构化 `generate`、持久化 `workflow()`（[Agent API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-api.zh-CN.md) · [组合应用](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.md) · [工作流](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/workflow.zh-CN.md)）
- **多租户网关与治理**：OIDC/SSO、配额、预算、审计与 OpenTelemetry / Prometheus（[HTTP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [租户网关](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tenant-gateway.md)）
- **知识库**：带引用校验的问答、PostgreSQL `FORCE RLS` + `pgvector`、Dify / RAGFlow 适配（[知识 API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.zh-CN.md)）
- **业务连接器与受控 DSH 能力层**：`defineConnector`、OpenAPI 转工具、飞书通知；通过 `/capabilities` 将 DSH 插件、MCP、Skill 统一纳入 allow/deny/审批、配额与审计（[连接器](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors.md) · [能力层](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.zh-CN.md)）
- **离线测试与多语言客户端**：`scripted` 与真实模型录制/无 Key 回放（`cassetteModel`）；浏览器（React/Vue/Vercel AI SDK）、Go 与 Python 客户端（[测试](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.zh-CN.md) · [客户端兼容性](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md)）
- **统一 DSH Workspace（Studio + 工作台合一）**：基于 DeepSeek Harness `AppFrame` 打造单一 React 18 前端，集成对话驱动交互审批表单、可视化审批收件箱、策略编辑、操作审计、应用预算与企业知识库检索；本地单机体验默认免密直进，生产环境显式配置 `DSH_SESSION_TOKEN` 自动保持严格鉴权（[Studio 包](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.zh-CN.md)）

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/studio-approvals.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/studio-approvals.png" width="100%" alt="DSH Workspace 审批收件箱与写操作护栏检查器：展示 authorize 鉴权、SoD 双人复核、幂等键、三步审批与回执对账状态"></a>
</p>
<p align="center"><em>DSH Workspace 审批收件箱与写操作护栏检查器（<code>@yuhangwu97/dsh-app-studio</code>）：统一展示 <code>authorize</code> 鉴权、SoD 双人复核、幂等键、三步审批链路与 CAS 回执对账状态（<a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/enterprise-workbench.png">企业知识检索视图截图</a>）。真实 UI，本地演示数据。</em></p>

## 精选指南

- **快速落地**：[30 分钟接入你的 ERP（采购审批 + 飞书）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md) · [模板收敛（主推 `replenishment` / `procurement-feishu` / `returns`）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md)
- **安全与合规参考**：[审计报告样例](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit-report-sample.md) · [威胁模型](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/threat-model.md) · [合规映射（自评）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/compliance.md) · [安装体积预算](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/size-budget.zh-CN.md)
- **完整开发参考**：[中文完整指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [English README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [文档索引](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md)
- **0.13.0 明细与 `main` 开发中特性（Unreleased）**：Middleware、Definitions、Eval、A2A/MCP Server、Saga、UI/Plugin/Trace/Edge 等完整边界与验证状态见 [0.13.0 特性与 Unreleased 路线图](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md) 与 [CHANGELOG](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md)。

## 项目状态与已知边界

项目处于 **1.0 之前（pre-1.0）**，采用前请了解以下现状：

- **发布闭环进行中**：核心包 `@yuhangwu97/dsh-app-sdk@0.13.0` 已发布到 npm；5 个伴随包（`client`、`studio`、`plugin-kit`、`runtime-dsh`、`guardrails`）首次 npm 发布待完成，暂通过 [GitHub Release v0.13.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) tarball 安装（包名与导入路径一致，见[分发说明](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md)）。
- **验证边界如实标注**：核心护栏与工作流具备完整离线确定性测试；部分扩展模块（11 个厂商写入 recipe 骨架、SIEM/OPA/SCIM/Edge 适配等）目前为结构化契约与离线测试，尚未针对真实第三方厂商 API 完成线上验证，详见 [unreleased.md](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md)。
- **DSH 运行时仍为候选版**：当前固定 `@deepseek-ai/*@0.3.0-rc.4`（旧版 `0.12.0` 曾内嵌 `0.2.2-rc.5`）；从 `0.13.0` 起核心包不再默认安装 DSH，升级变更见 [0.12 → 0.13 迁移指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-0.13.md)。
- **API 仍可能演进**：小版本间如有破坏性改动，提供 `dsh-app migrate` 自动改写与完整[更新日志](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md)。
- **开放设计伙伴**：目前处于早期阶段（0 个已确认外部设计伙伴），欢迎提 [Issue](https://github.com/yuhangwu97/dsh-app-sdk/issues) 或查看[设计伙伴计划](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md)。

## 许可证

[MIT](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)
