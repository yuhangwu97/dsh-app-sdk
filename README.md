<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<h3 align="center">企业级 AI Agent 应用 SDK（基于 DeepSeek Harness）+ 薄 DSH 能力消费/治理层：既能像普通 SDK 一样构建 Agent/应用、网关、知识库、审批流，又能把 DSH 插件/连接器生态能力安全接进来，统一做策略、审批、配额、审计、可观测与 Studio 管控。</h3>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.13.0"><img src="https://img.shields.io/badge/npm-v0.13.0-0ea5e9?style=flat-square" alt="npm v0.12.0"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/status-pre--1.0-f59e0b?style=flat-square" alt="pre-1.0">
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/">官网</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md">审批指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文完整指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">更新日志</a>
</p>

---

让大模型查数据很容易，**让 Agent 下采购单、退款、调库存很难**：请求会重试、审批要等人、网络会在提交后断开，事后谁也说不清"到底写没写进去"。

DSH App SDK 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 TypeScript SDK，夹在模型和业务系统之间，专门管"写"这条路径：

| 当 Agent… | SDK 会… |
| --- | --- |
| 调用写工具 | 先用 `authorize` 校验**是谁**在发起，不通过就什么都不执行 |
| 发起超过阈值的写操作 | **挂起运行**，等另一个人审批；进程重启后审批状态仍在 |
| 重复发起同一笔写入 | 给业务服务同一个**幂等键**，保证只写一次 |
| 写入成功但回包丢了 | 按回执**对账**，而不是再提交一次 |
| 运行结束 | 返回每笔已完成写入的**回执**，每个决策都有审计记录 |

> 本项目为独立开源项目，与 DeepSeek 官方无隶属或背书关系。

## 3 分钟看效果

补货 Agent 场景：东仓缺 8 件，Agent 核对西仓库存、报价和预算，经采购、财务审批后下单。全程用脚本模型离线运行，不需要 API Key 或数据库。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.13.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase      # 采购 + 财务两级审批 → 生成 PO-001
npm start -- lost-reply    # 调拨已提交但回包丢失 → SDK 对账
```

`lost-reply` 跑完的台账如下：调拨**只写了一次**，SDK 是通过**查询回执**确认结果的，没有重试：

```text
业务台账 { EAST: 10, WEST: 12, purchase: null, writeCalls: 1, receiptQueries: 1 }
```

演示需要 Node.js 24（见[环境要求](#环境要求)）。场景详解见[补货指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.md)。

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
  },

  // 5. 业务服务按幂等键只写一次，并以同一个键保存回执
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

`ownsOrder`、`isManager`、`sessions`、`receipts`、`refundService` 是你自己的业务代码。同一个 `app` 也可以通过 `app.handler` 直接挂到 HTTP/SSE。四条路径（`auto`、`approve`、`reject`、`lost-reply`）都能离线跑，见 [`examples/tool-approval.mjs`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs)。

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

SDK 保证什么，哪些要你自己负责：

- **SDK 保证**：只有 `authorize` 通过（需要审批时，还要另一个审批人批准）才执行写入；审批状态在进程重启后仍然有效（检查点用原子 CAS 写入）；中断的执行只会对账，不会自动重试。
- **业务服务必须**：在**同一个事务**里完成写入，并以同一个 `idempotencyKey` 保存回执。SDK 没法把一个本身不幂等的接口变成幂等。
- **注意**：不走审批的直接写入，请给写工具加上 `approval.idempotencyKey: (input, who) => input.orderId`（例如订单号；返回值 1..256 字符，首字符 `[A-Za-z0-9]`，其余 `[A-Za-z0-9._:@/#+-]`）。SDK 会把业务键哈希成 `idempotencyKey = sha256(['business', tenant, scope, tool, businessKey])` 与 UUID 形状的 `runId`，同一业务键重试落到同一笔写入，不同业务键（即使参数相同）是不同写入；业务键不会原样传给下游。未提供回调的旧工具仍按 `租户 + 作用域 + 工具 + 参数` 推导（参数完全相同的两次调用会被合并），开发环境会发出一次 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` 警告（`NODE_ENV=production` 静默）；非法声明/返回值/抛错 → `INVALID_INPUT`（`approval.idempotencyKey`），不执行写入。挂起审批的写入仍使用按运行持久化的幂等键（execute 与 reconcile/readReceipt 共用），不调用 `idempotencyKey` 回调；跨不同审批运行的业务键去重尚未实现。`defineConnector`/`BusinessGateway` 也支持顶层 `idempotencyKey`/`required` 或嵌套 `approval: { required, idempotencyKey }`，`procurement-feishu` 模板使用 `({ quoteId }) => quoteId`：同一业务键重试只写一次，不同业务键即使参数相同也是不同写入；审批挂起流程不变；非法配置/回调返回 `INVALID_INPUT`。

详见：[工具审批](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md) · [审批检查点](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/checkpoint.zh-CN.md) · [持久化运行](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) · [审计](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit.md) · [错误码](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.zh-CN.md)

## 新指南与模板（下个版本 / Unreleased）

以下文档随 0.13.0（tag `v0.13.0`、GitHub Release；核心 SDK 0.13.0 在 npm；五个伴随包首次 npm 发布待完成）提供；最新 UI/工具执行/插件与 Skill/轨迹可观测/Edge 一批为 post-0.13.0 Unreleased：

- [30 分钟接入你的 ERP：采购审批与飞书通知](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md)（[English](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md)）— 生成 `procurement-feishu`、离线演示、接入 ERP、审批/幂等/回执与审计。
- [procurement-feishu 模板指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/procurement-feishu.md) — 文件、环境变量、PostgreSQL 默认/失败关闭、飞书通知、确定性离线演示与限制。
- [模板收敛](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) — `dsh-app init` 共 **25** 个名称（10 base + 6 domain + 9 pilot）；主推 3 个：`replenishment`、`procurement-feishu`、`returns`（其余 22 个为 secondary）；0.13.0 不删除旧名称。
- [审计报告样例](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit-report-sample.md) · [设计伙伴计划](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md) · [文档索引](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md)。
- [写护栏内核规范](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-guardrail-kernel.md) 与 [MCP 审批代理原型](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/mcp-approval-proxy.md) 已提取为独立包 [`@yuhangwu97/dsh-app-guardrails`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md)（`guardrails/`，版本 0.13.0，**首次 npm 发布待完成**；不依赖 DSH/core；kernel + MCP proxy + Vercel AI SDK 与 LangGraph 真实离线验证（`ai@7.1.20`：`tool()`/`generateText`/`MockLanguageModelV4`；`@langchain/langgraph@1.8.2`：`StateGraph`/`interrupt()`/`Command(resume)`，结构工具形状、不是 `@langchain/core` `tool()` 直接替换）；Mastra 仅结构（`@mastra/core@1.91.0` 未安装）、Dify 仅结构 fake fetch；`ai`/`@langchain/langgraph` 仅 devDependencies 不打包；共 21 个测试（17 结构 + 4 真实）；26 个错误码、无第 27 个；发布集成待完成；另含 HTTP sidecar/OpenAPI（`@yuhangwu97/dsh-app-guardrails/http`：`/v1/authorize|approve|execute|reconcile|receipts/{key}|audit`；`guardrails/openapi.json` 随包发布；无 TLS/OAuth/SSE）与 Write-Safe 自检/徽章（`@yuhangwu97/dsh-app-guardrails/conformance`；14 条不变量；kernel/HTTP 14/14、MCP 13 通过+1 诚实跳过；自检标签，不是认证/审计/安全保证；无中央机构/单一维护者；跳过项如实报告），见 [Write-Safe conformance](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-safe-conformance.md)；工具/模型中间件（0.13.0 已发布；`/runtime`）：`wrapTool`/`wrapModel` + `retry`/`cache`/`redact`/`timeout`/`metrics`/`validate`/`mock`（工具）与 `fallback`/`routing`/`retryModel`/`cacheModel`/`repairJson`/`metricsModel`/`timeoutModel`（模型）；写操作默认安全、仅日志脱敏、保留 usage、13 个测试——见[中间件](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/middleware.md)；SDK P0/P1（0.13.0 已发布）；0.13.0 之后 Unreleased 批次：Client/UI SDK（`/gateway`/`/client`：`renderApprovalCard`/`renderToolCall`/`renderCitations`/`renderArtifact`/`summarizeToolInput`；`createStreamingChat` 增量/工具事件/取消/错误/可选 `Last-Event-ID` 重连；`parseUiSse`/`parseUiNdjson`；`createNextProxyHandler`/`createReactServerUi`；React/Vue 绑定；无真实 React/Vue/Next 运行时测试、markdown 纯文本、脱敏非 DLP、Next 不转发 cookie）；Plugin/Skill SDK（`/runtime`：`defineSkill`/`renderSkill`/`skillFromMarkdown`/`evaluateSkill`/`runSkillEval`；`createSkillRegistry`/`createPluginRegistry` 版本/CAS/stable/rollback/0600 文件；`definePlugin`/`pluginDescriptor`/兼容性/自测；**热重载未实现**；权限仅描述性）；Observability（`/runtime`：trace viewer/timeline、`traceAt` 时间旅行、`compareTraces`/`diffTraces`、成本归因宿主定价、缓存 token、`traceToOtelSpans`；trace 状态不是确定性重执行）；Edge/Serverless（`/gateway`：`createEdgeHandler` 等 Request→Response、/v1/app|ask|chat|run 子集、JSON+SSE、Bearer/apiKey/tenant、CORS；无 Node-only 导入；无平台适配/Durable Objects/KV/R2；仅结构/离线测试）。详见 [UI SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/ui-sdk.md) · [Plugin/Skill SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-skill-sdk.md) · [Trace observability](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/trace-observability.md) · [Edge/serverless](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/edge-serverless.md)；并行/流式工具执行（Unreleased；`/runtime`）：`executeTools`/`runTools`/`streamTools`/`executeToolStream`（默认顺序、并发 1..8、结果按输入顺序、per-call 错误/continueOnError、maxToolCalls 64、timeout/deadline/signal、progress/result 事件、seq 递增、onEvent 有序尽力而为；直接工具保留 authorize/回执/幂等/`wrapTool`；**审批工具绝不直接 invoke**——需宿主 `approvalScope` 否则 `NOT_CONFIGURED`；无隐式重试/缓存/去重；事件不含参数/错误细节；仅事件脱敏/裁剪，返回结果保留完整输出；JS 无法强制取消——abort 信号 + `abortGraceMs`；未接入 HostModel/DSH 循环）；12 个测试——见[并行与流式工具执行](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-execution.md)；记忆深度（`createPostgresCapabilityMemoryStore`/`postgresCapabilityMemoryStoreSchema`；`createSemanticMemoryStore` 注入 embed/rerank；`createMemoryDepthStore`/`createCompressedMemory` TTL/prune/ACL/compress；DSH 插件工具默认内建 `requiresApproval`（`readOnlyTools`/`readOnlyPlugins` 显式信任只读，`writeTools` 强制写；需配置 `approval.reviewer`））；连接器广度（GraphQL→工具读/写审批；入站 Webhook HMAC/去重/不自动调模型；OAuth refresh 单飞/401 重试；分页/幂等键；契约测试/沙箱结构）；知识深度（HTML/email 正则提取非完整解析；PDF/audio 宿主注入 extractPdf/transcribe；宿主 rerank；版本/过期；有界 agentic RAG）；Saga（补偿逆序/定时器/信号/事件日志无参数/幂等重试/reconcile/租户；宿主驱动、无守护进程、无 exactly-once/分布式锁）。详见 [Memory depth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/memory-depth.md) · [Connectors breadth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors-breadth.md) · [Knowledge depth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-depth.md) · [Saga](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/saga.md)；定义与注册表（0.13.0 已发布；`/runtime`）：`definePrompt`/`renderPrompt`/`renderPromptMessages`（仅 `{{var}}`/`{{>partial}}`，无 JS/条件/循环；缺失/未知 → `INVALID_INPUT`；32 KiB 模板/64 KiB 输出/深度 8）；`defineAgent`/`createAgentFromDefinition`（`instructions`/`instructionsPath`/`prompt` 三选一；model 仅字符串或 HostModel；tools 名称引用；approvals 仅描述元数据；fail-closed；不调用 `createAgent`）；`defineWorkflow`/`workflowDescriptor`（结构步骤、不执行）；`createDefinitionRegistry`/`createAgentRegistry`/`createPromptRegistry`/`resolveAgent`（版本 + CAS、canary 确定性分桶、`byTenant` 仅内存、rollback、多租户、文件注册表 0600/≤1 MiB/无跨进程锁）；YAML/JSON 加载器（≤256 KiB、相对 instructionsPath ≤64 KiB、安全校验）；11 个测试——见[定义与注册表](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/definitions.md)；Eval/Benchmark SDK（`/testing`：`defineEval`/`runEval`/`compareEval`/`formatEvalReport`；离线；judge/baseline 宿主注入；CLI `dsh-app eval`）、A2A 服务端（`/gateway`：Agent Card、JSON-RPC `message/send`/`message/stream`/`tasks/get`/`tasks/cancel`；结构 A2A、非完整规范合规）、MCP 服务端模式（`initialize`/`ping`/`tools/list`/`tools/call`；HTTP + 可选 stdio；工具/Agent-as-tool；审批写不绕过；仅 tools）、OpenAI 兼容端点（`/v1/chat/completions` 非流/SSE+`[DONE]`、function tools 循环、usage；`/v1/responses` 最小；子集、非 OpenAI SDK 测试）+ 可恢复 SSE（单调事件 id、Last-Event-ID 重放后转直播、TTL/maxEvents；内存/进程内、未接入 `/v1/app`）、上下文工程（`createContextPipeline`/`applyContext`/`wrapHostModel`/`createPromptCache`/`createWorkingMemory`/`truncateWithMarker`/`estimateTokens`；工具输出裁剪/证据不可信/工作记忆/提示缓存；仅宿主模型）。详见 [Eval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/eval.md) · [A2A/MCP server](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/a2a-mcp-server.md) · [OpenAI-compatible](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openai-compatible.md) · [Context engineering](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/context-engineering.md)；另含 11 个写入 recipe 契约骨架（SAP/NetSuite/Dynamics/Salesforce/金蝶/用友/钉钉/企微/飞书/Jira/ServiceNow/支付退款，共 35 个工具；`contract-skeleton`/`verified:false`，未对真实厂商 API 验证，无密钥/URL）P0 产品化（库在树中、包尚未发布、非生产加固）：MCP HTTP 加固（headers/headerProvider/oauth token、SSRF allowPrivate、redirect error/follow、401/403/429/timeout 映射、按租户/工具 rateLimit、onApproval 钩子；stdio 不变；无 reconnect/OAuth refresh/透明代理/分布式限流）；审批收件箱 `createApprovalInbox`（多级链/SoD/委托不扩权/升级提醒/tick/超时/幂等决定；内存/文件/自定义存储；租户隔离；飞书/钉钉/企微/Slack/Teams/Email 结构化载荷构建器；不是执行器；Studio 收件箱独立）；`createPostgresReceiptStore`/`postgresReceiptStoreSchema`（结构 pool、CAS+lock_timeout、16 KiB 输出、argsHash/requestId 无原始参数、无 pg 依赖）；`createReconcileWorker`（runOnce/pending/close 宿主调用无定时器；null 保持 pending/attempts/backoff；CAS 冲突重试；从不执行/重提交）；`createAuditExporter`（allowlist 字段/redactKeys/过滤/JSON/CSV RFC4180/保留；结构化 Splunk HEC/Elastic bulk/Teams webhook；无 PDF/WORM/持久归档；未对真实 SIEM 验证）；`createGuardrailPolicy`（条件/结果 dual_control/链/SoD/budgets 宿主 usage/simulate/explain/版本 CAS/OPA/Cedar 结构/采购-费用-退款模板）；`createAgentIdentity`（链校验/委托不扩权/服务账号/OIDC/SCIM 结构/RBAC/ABAC/审批权限/租户隔离）；同键不同参数（argsHash → `INVALID_INPUT`，不执行/不覆盖；secret-like keys 排除；旧回执兼容）。测试：guardrails 共 70（17 package + 4 real + 10 inbox + 8 ops + 12 HTTP/Write-Safe + 10 recipes + 9 policy/identity）。详见 [Guardrails package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md)。 与离线 mock ERP 沙箱 `examples/guardrails/mock-erp.mjs`，见 [recipes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/guardrails/recipes/README.md)）。
- 新包：`@yuhangwu97/dsh-app-runtime-dsh`（DSH 运行时，0.13.0，**首次 npm 发布待完成**）与 `@yuhangwu97/dsh-app-guardrails`（独立护栏包，0.13.0，**首次 npm 发布待完成**）均在 0.13.0 中（已随 v0.13.0 tag/GitHub Release 发布；首次 npm 发布待完成）；旧 `release/0.13.0` 分支（`08a173e`）已过期，以 tag/`1a0d8de` 为准。
- [开放核心与许可边界（提案）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/open-core.zh-CN.md) · [设计伙伴外联工具包（0 个确认伙伴）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partner-outreach.md) · [模板别名/弃用](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md)：`dsh-app init approval` 现为 `procurement-feishu` 的弃用别名（生成 procurement-feishu 并提示）；secondary 模板在 stderr 警告并指向主推 3 个，primary 静默；`init --help`/`init <template> --help` 可用。

## 安装

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.13.0
```

### 环境要求

| 模式 | Node.js | 说明 |
| --- | --- | --- |
| 宿主模式（自带模型适配，不启动 DSH 运行时） | `>=22` | `createAgent`、工具、审批、网关 |
| DSH 模式（`model: 'deepseek'`、`scripted()` 测试模型、DSH 插件、能力层 DSH worker） | `^24.22.3 \|\| >=26.13.1` | 0.12.0 将 DSH `0.2.2-rc.5` 作为可选依赖固定版本；`main`（Unreleased）拆出 `@yuhangwu97/dsh-app-runtime-dsh`（固定 8 个 `@deepseek-ai/*@0.3.0-rc.4` 依赖），核心不再自动安装 DSH；DSH 模式/插件/能力 worker 需 `npm install @yuhangwu97/dsh-app-runtime-dsh`（缺失时 `NOT_CONFIGURED`：`Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh`）；核心/宿主模式仍支持 Node.js 22+ |

运行 `npx dsh-app doctor` 可以查看当前环境支持哪种模式。

## 能力地图

审批和对账是核心。围绕它们，SDK 还提供 Agent 应用上生产需要的其他部分，都可以按需选用：

- **Agent 与应用**：`createAgent`、`createApp`、流式输出、Zod 校验的 `generate`、持久化 `workflow()`（[Agent API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-api.zh-CN.md) · [组合应用](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.md) · [工作流](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/workflow.zh-CN.md)）
- **多租户网关**：OIDC/SSO、配额、预算、OpenTelemetry/Prometheus（[HTTP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [租户网关](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tenant-gateway.md)）
- **知识库**：带引用校验的问答、PostgreSQL RLS + pgvector、Dify/RAGFlow（[知识 API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.zh-CN.md)）
- **业务连接器**：`defineConnector`、OpenAPI 转工具、飞书（[连接器](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors.md)）
- **受控接入 DSH 生态**：DSH 插件、MCP、Skill 统一走 allow/deny/审批、配额和审计（[能力层](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.zh-CN.md)）
- **离线测试**：用真实模型录制一次，之后无 Key 回放，并断言工具回执（[测试](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.zh-CN.md)）
- **客户端**：浏览器（React/Vue/Vercel AI SDK）、Go、Python（[客户端兼容性](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md)）
- **Studio**：管理控制台，含策略编辑、账本、队列与 Webhook，以及员工工作台（[Studio](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.zh-CN.md)）

完整 API、CLI 和架构说明见[中文完整指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md)或 [English README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md)。

## 项目状态

项目仍处于 **1.0 之前**，依赖它之前请先了解：

- **小版本之间 API 仍可能变化**。`dsh-app migrate` 能自动改写大部分破坏性变更，详见[更新日志](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md)。
- **核心 SDK 0.13.0 已发布到 npm**；五个伴随包（client、Studio、plugin-kit、`@yuhangwu97/dsh-app-runtime-dsh`、`@yuhangwu97/dsh-app-guardrails`）首次 npm 发布待完成，暂从 [GitHub Release v0.13.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) 的 tarball 安装（包名/import 路径不变；[分发说明](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md)）。
- **安装体积预算（如实说明）**：核心包（仅宿主模式）**≤30 MiB**（实测 29.4 MiB / 30 个包，SDK 自身约 4.04 MiB + 依赖树约 25.36 MiB）；DSH 模式（核心 + `@yuhangwu97/dsh-app-runtime-dsh`）**≤750 MiB**（实测 748.5 MiB / 670 个包 / 390 个 `@deepseek-ai` 目录）。此前 `<15 MiB` 目标**未采纳**：裁剪到 13.05 MiB/6 个包会失去默认 MCP/模板/Schema/YAML 能力（装回 MCP 适配约 21.6 MiB）；`@yuhangwu97/dsh-app-mcp` 是未来可选拆分。详见[核心安装体积预算](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/size-budget.zh-CN.md)；`node scripts/core-size.mjs [--measure <node_modules>]` 为可选发布门禁。发布版 0.12.0 仍包含可选 DSH 依赖；`main`（Unreleased）已拆分出独立 DSH 运行时包。
- **DSH 运行时仍是候选版**（0.12.0 使用 `0.2.2-rc.5`；`main` 的 DSH 固定版本在 `@yuhangwu97/dsh-app-runtime-dsh` 中为 `0.3.0-rc.4`，DSH 模式/插件/能力 worker 需安装该包）。
- **直接写入请提供 `approval.idempotencyKey`**（例如订单号）；未提供时回退到按参数推导的幂等键，开发环境会发出 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` 警告（见[一次写入怎么走](#一次写入怎么走)）。
- **主分支 `main` 是 0.13.0 之后的 Unreleased**（下一批 UI/工具执行/插件与 Skill/轨迹可观测/Edge；tag `v0.13.0` / GitHub Release 已发布，核心 SDK 0.13.0 在 npm，五个伴随包首次 npm 发布待完成）；`npm ci` 需要 npm 11（`packageManager: npm@11.21.3`；本地可用 `npx --yes npm@11.21.3 ci`），`build:core` 在 Node 22 上需要 DSH 声明；提交前运行 `npm run check:docs` 校验 README/llms 的 DSH/Node 版本声明。

欢迎提交问题和设计反馈：[提 issue](https://github.com/yuhangwu97/dsh-app-sdk/issues)。

## 许可证

[MIT](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)
