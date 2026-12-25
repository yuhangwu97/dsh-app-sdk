# DSH App SDK 中文开发指南

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 面向 DeepSeek Harness 的开源企业 AI Agent SDK"></a>
</p>

[中文速览](README.md) · [English](README.en.md) · [官网](https://yuhangwu97.github.io/dsh-app-sdk/) · [概览](#概览) · [包](#包) · [快速开始](#快速开始) · [核心开发体验](#核心开发体验0120) · [架构与子路径](#架构与子路径导出) · [Studio](#企业控制台与工作台studio-包) · [插件与-plugin-kit](#插件作者与-ciplugin-kit) · [升级与迁移](#升级与迁移) · [文档索引](#文档索引)

<a id="定位"></a>

## 定位

**像普通 SDK 一样构建 Agent 与企业应用，同时把 DSH 生态能力安全接进来。** DSH App SDK 是构建在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 之上的企业级 AI Agent 应用 SDK：`createAgent`/`createApp`、多租户网关、知识库与记忆、审批与持久化工作流、连接器、客户端与可观测性一应俱全；其上还带一层**薄 DSH 能力消费与治理层**（`@yuhangwu97/dsh-app-sdk/capabilities`）——原生只读 web 与出站通知、工具型 DSH 插件接入、官方预设、连接器目录与经审查的 MCP 预设——统一纳入策略、审批、配额、审计、可观测与 Studio 管控。

## 它是什么 / 它不是什么

- **它是** 企业级 Agent **应用** SDK，外加一层在企业治理下消费 DSH 生态能力的薄层。
- **它不是** DSH UI 克隆、插件市场或 DSH 运行时替代品；DSH 提供 harness/运行时，SDK 负责企业应用 + 治理侧。
- **它不是** 对官方 DSH 能力的重新实现：官方预设经过验证并固定版本，连接器与 P3 MCP 预设通过 DSH 工具链列出和安装。
- 核心保持精简：**18 个根运行时导出**，宿主/无 DSH 模式可用，DSH 插件代码只在 DSH 子进程 worker 中运行。

## 能力地图

| 领域 | 包含内容 | 文档 |
| --- | --- | --- |
| Agent 运行时 | `createAgent`、宿主授权 `tool()`/`z`、`run`/`stream`/`generate`、指令、宿主与 DeepSeek/OpenAI 兼容模型 | [Agent API](docs/agent-api.zh-CN.md) · [Node.js](docs/node-api.zh-CN.md) |
| 组合应用与工作流 | `createApp`/HTTP/SSE、预设、会话、`workflow({ durable })`、DAG、团队、审批检查点 | [组合应用](docs/composed-app.md) · [持久化工作流](docs/workflow.md) |
| 知识与记忆 | 文档导入、带引用校验的 `askKnowledge`、PostgreSQL RLS + pgvector、Dify/RAGFlow、会话记忆 | [知识 API](docs/knowledge-api.zh-CN.md) · [RAG](docs/rag.md) |
| 业务连接器 | 六大领域、`defineConnector`、OpenAPI 工具/UI、飞书/Gitea/PostgreSQL 视图 | [连接器](docs/connectors.md) |
| 审批与可靠性 | 条件审批、确定性键、`reconcile`、检查点、持久化运行、`DshError`（26 个错误码）、恢复 | [工具审批](docs/tool-approval.md) · [持久化](docs/durable.md) |
| 网关与治理 | 租户网关/HTTP、OIDC/SSO、收件箱/任务、审计、预算/账本、配额、OTel/Prometheus、PostgreSQL HA | [HTTP](docs/http.md) · [架构](docs/architecture.md#中文架构概览) |
| **DSH 能力层** | `/capabilities`：原生 web/notify、温热 worker 接入 DSH 插件 + 别名、策略 allow/deny/approval、审批写工具、文件/内存/Postgres 策略存储、共享 Postgres 配额、审计、Studio 策略编辑器/审计/通知、官方预设、连接器目录 + `connectors list`/`install`、P3 MCP 预设 | [能力层](docs/capabilities.zh-CN.md) · [设计](docs/enterprise-capability-design.md) |
| Studio | 控制台/连接器设计/模型网关/账本/队列/Webhook/验收器、员工工作台、Capabilities 管理页 | [Studio 包](docs/studio-package.zh-CN.md) |
| 客户端与接口 | TypeScript/Node.js、Go、Python 进程内 + HTTP/SSE、浏览器客户端 + React/Vue/Vercel、OpenAPI | [客户端兼容性](docs/client-compatibility.md) |
| CLI 与模板 | `dsh-app`（`doctor`/`add`/`plugins`/`capabilities`/`connectors`/`migrate`/`test`/`dev`/`console`/`verify`/`init`）+ **25** 个 `init` 名称（3 个主推：`replenishment`、`procurement-feishu`、`returns`；22 个 secondary） | [DSH](docs/dsh.md#中文说明) · [模板](examples/templates/README.md) · [模板收敛](docs/template-convergence.md) |
| 测试与工程 | `scripted`、cassette 录制/回放、`expectToolCall`、`dsh-app test`、plugin-kit `test`/`report`/`badge`/`matrix`、5 层守卫 | [测试](docs/testing.zh-CN.md) · [plugin-kit](docs/plugin-kit.zh-CN.md) · [架构](docs/architecture.md#中文架构概览) |
| 文档与站点 | 文档站（中/英）、9 篇深度文章、演练/在线试跑、`llms.txt`、Agent 指南、迁移指南 | [官网](https://yuhangwu97.github.io/dsh-app-sdk/) · [Agent 指南](docs/agent-guide.zh-CN.md) |

详见[能力层中文指南](docs/capabilities.zh-CN.md)；当前成熟度与剩余工作见下文与 [CHANGELOG](CHANGELOG.md)。

## 当前成熟度与边界

**优势：** 带回执与确定性键的审批写操作；持久化工作流与恢复/回滚；带审计/账本/配额与 PostgreSQL HA 的多租户网关；真正轻薄的 DSH 生态接入层（插件、连接器、预设）与确定性别名、企业策略/配额/审计；离线测试与 cassette 回放；Studio 控制台 + 能力治理。当前代码树：**203 个源文件 / 938 条内部导入 / 0 个分层违规**，**490 个打包文件**（约 941 KiB 打包），**787 个测试**全部通过。

**限制与剩余工作：** 0.13.0 已发布：DSH 运行时拆分为 `@yuhangwu97/dsh-app-runtime-dsh`（核心不再自动安装 DSH；发布版 0.12.0 仍含可选 DSH 依赖；核心包 **≤30 MiB** 预算（实测 29.4 MiB/30 个包）；DSH 模式 **≤750 MiB** 预算（实测 748.5 MiB/670 个包）；`<15 MiB` 目标未采纳（见 docs/size-budget.zh-CN.md））；独立 `@yuhangwu97/dsh-app-guardrails` 包（仅 fake/结构测试，尚未发布）；模板别名（`approval` → `procurement-feishu`，secondary 弃用警告，`init --help`）；`defineConnector`/`BusinessGateway` 连接器级 `idempotencyKey`（顶层或嵌套 `approval`；`procurement-feishu` 使用 `({ quoteId }) => quoteId`；同一业务键重试去重、不同业务键保持独立；审批流程不变；非法配置 → `INVALID_INPUT`）；开放核心/外联文档均为提案（0 个确认伙伴）。P3 已实现：**可选启用的原生记忆能力包**（`memory_remember`/`memory_search`/`memory_recall`/`memory_forget`；运行时 `memory?` 默认禁用；写操作内在审批、读取默认启用；租户+用户 ACL；内存/文件存储 4 MiB/0600/原子；尚无 Postgres 存储；不可信数据/不静默采集/审计不含记忆文本）、**本地插件安装注册表 + 回滚**（`plugins rollback`/`registry`/`history`；`.dsh-plugins/registry.v1.json` + 快照；单层 `previous` 消费；无远端注册表/自动升级/tarball 完整性/GC）、**P3 预设隔离安装验证**（3 个验证——`modlens`/`dsh-genui`/`next-ai-drawio`；7 个失败、3 个跳过、4 个 dry-run、1 个未找到、2 个不适用；17 个未验证；全部仅文档、不自动安装/接入应用运行时）。**剩余：** P3 预设更深入的安装/审查（桌面/OS/客户端），可选兄弟包拆分（已评估并推迟——保留核心 `./capabilities` 子路径），以及现有边界：写审批是全局宿主分类、无内置幂等键/下游事务且默认 `reconcile: null`；Studio 策略编辑器只写本地文件策略（原始 JSON；审计只覆盖 `capabilityNotify`/`capabilityPolicy`）；`dsh-app connectors install` 需要本地 DSH CLI；不实现 DSH UI/shell/fs/桌面/视觉；官方预设晋升已关闭（4 个清单验证 + 11 个仅文档）。**npm：** 核心 `@yuhangwu97/dsh-app-sdk@0.13.0` 已发布；Studio、plugin-kit 与浏览器客户端暂通过 GitHub Release 归档分发，等待首次 npm 发布；`main` 包含 Unreleased 变更（见 [CHANGELOG](CHANGELOG.md)）。

## 新指南与模板（0.13.0 已发布 + Unreleased 下一批）

以下文档随 0.13.0（tag `v0.13.0`、GitHub Release；核心 SDK 0.13.0 在 npm；五个伴随包首次 npm 发布待完成）提供；最新 UI/工具执行/插件与 Skill/轨迹可观测/Edge 一批为 post-0.13.0 Unreleased：

- [30 分钟接入你的 ERP：采购审批与飞书通知](docs/erp-integration-30min.zh-CN.md)（[English](docs/erp-integration-30min.md)）— 生成 `procurement-feishu`、离线演示、接入 ERP、审批/幂等/回执与审计。
- [procurement-feishu 模板指南](examples/templates/procurement-feishu.md) — 文件、环境变量、PostgreSQL 默认/失败关闭、飞书通知、确定性离线演示与限制。
- [模板收敛](docs/template-convergence.md) — `dsh-app init` 共 **25** 个名称（10 base + 6 domain + 9 pilot）；主推 3 个：`replenishment`、`procurement-feishu`、`returns`（其余 22 个为 secondary）；0.13.0 不删除旧名称。
- [审计报告样例](docs/audit-report-sample.md) · [设计伙伴计划](docs/design-partners.md) · [文档索引](docs/README.md)。
- [写护栏内核规范](docs/write-guardrail-kernel.md) 与 [MCP 审批代理原型](docs/mcp-approval-proxy.md) 已提取为独立包 [`@yuhangwu97/dsh-app-guardrails`](docs/guardrails-package.md)（`guardrails/`，0.13.0，**首次 npm 发布待完成**；不依赖 DSH/core；kernel + MCP proxy；Vercel AI SDK 与 LangGraph 真实离线验证（`ai@7.1.20`、`@langchain/langgraph@1.8.2`；LangGraph 为结构工具形状、不是 `@langchain/core` `tool()` 直接替换）；Mastra 仅结构（`@mastra/core@1.91.0` 未安装）、Dify 仅结构 fake fetch；`ai`/`@langchain/langgraph` 仅 devDependencies 不打包；共 21 个测试（17+4）；26 个错误码、无第 27 个；发布集成待完成；另含 HTTP sidecar/OpenAPI（`@yuhangwu97/dsh-app-guardrails/http`：`/v1/authorize|approve|execute|reconcile|receipts/{key}|audit`；`guardrails/openapi.json` 随包发布；无 TLS/OAuth/SSE）与 Write-Safe 自检/徽章（`@yuhangwu97/dsh-app-guardrails/conformance`；14 条不变量；kernel/HTTP 14/14、MCP 13 通过+1 诚实跳过；自检标签，不是认证/审计/安全保证；无中央机构/单一维护者；跳过项如实报告），见 [Write-Safe conformance](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-safe-conformance.md)；工具/模型中间件（0.13.0 已发布；`/runtime`）：`wrapTool`/`wrapModel` + `retry`/`cache`/`redact`/`timeout`/`metrics`/`validate`/`mock`（工具）与 `fallback`/`routing`/`retryModel`/`cacheModel`/`repairJson`/`metricsModel`/`timeoutModel`（模型）；写操作默认安全、仅日志脱敏、保留 usage、13 个测试——见[中间件](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/middleware.md)；SDK P0/P1（0.13.0 已发布）；0.13.0 之后 Unreleased 批次：Client/UI SDK（`/gateway`/`/client`：`renderApprovalCard`/`renderToolCall`/`renderCitations`/`renderArtifact`/`summarizeToolInput`；`createStreamingChat` 增量/工具事件/取消/错误/可选 `Last-Event-ID` 重连；`parseUiSse`/`parseUiNdjson`；`createNextProxyHandler`/`createReactServerUi`；React/Vue 绑定；无真实 React/Vue/Next 运行时测试、markdown 纯文本、脱敏非 DLP、Next 不转发 cookie）；Plugin/Skill SDK（`/runtime`：`defineSkill`/`renderSkill`/`skillFromMarkdown`/`evaluateSkill`/`runSkillEval`；`createSkillRegistry`/`createPluginRegistry` 版本/CAS/stable/rollback/0600 文件；`definePlugin`/`pluginDescriptor`/兼容性/自测；**热重载未实现**；权限仅描述性）；Observability（`/runtime`：trace viewer/timeline、`traceAt` 时间旅行、`compareTraces`/`diffTraces`、成本归因宿主定价、缓存 token、`traceToOtelSpans`；trace 状态不是确定性重执行）；Edge/Serverless（`/gateway`：`createEdgeHandler` 等 Request→Response、/v1/app|ask|chat|run 子集、JSON+SSE、Bearer/apiKey/tenant、CORS；无 Node-only 导入；无平台适配/Durable Objects/KV/R2；仅结构/离线测试）。详见 [UI SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/ui-sdk.md) · [Plugin/Skill SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-skill-sdk.md) · [Trace observability](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/trace-observability.md) · [Edge/serverless](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/edge-serverless.md)；并行/流式工具执行（Unreleased；`/runtime`）：`executeTools`/`runTools`/`streamTools`/`executeToolStream`（默认顺序、并发 1..8、结果按输入顺序、per-call 错误/continueOnError、maxToolCalls 64、timeout/deadline/signal、progress/result 事件、seq 递增、onEvent 有序尽力而为；直接工具保留 authorize/回执/幂等/`wrapTool`；**审批工具绝不直接 invoke**——需宿主 `approvalScope` 否则 `NOT_CONFIGURED`；无隐式重试/缓存/去重；事件不含参数/错误细节；仅事件脱敏/裁剪，返回结果保留完整输出；JS 无法强制取消——abort 信号 + `abortGraceMs`；未接入 HostModel/DSH 循环）；12 个测试——见[并行与流式工具执行](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-execution.md)；记忆深度（`createPostgresCapabilityMemoryStore`/`postgresCapabilityMemoryStoreSchema`；`createSemanticMemoryStore` 注入 embed/rerank；`createMemoryDepthStore`/`createCompressedMemory` TTL/prune/ACL/compress；DSH 插件工具默认内建 `requiresApproval`（`readOnlyTools`/`readOnlyPlugins` 显式信任只读，`writeTools` 强制写；需配置 `approval.reviewer`））；连接器广度（GraphQL→工具读/写审批；入站 Webhook HMAC/去重/不自动调模型；OAuth refresh 单飞/401 重试；分页/幂等键；契约测试/沙箱结构）；知识深度（HTML/email 正则提取非完整解析；PDF/audio 宿主注入 extractPdf/transcribe；宿主 rerank；版本/过期；有界 agentic RAG）；Saga（补偿逆序/定时器/信号/事件日志无参数/幂等重试/reconcile/租户；宿主驱动、无守护进程、无 exactly-once/分布式锁）。详见 [Memory depth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/memory-depth.md) · [Connectors breadth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors-breadth.md) · [Knowledge depth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-depth.md) · [Saga](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/saga.md)；定义与注册表（0.13.0 已发布；`/runtime`）：`definePrompt`/`renderPrompt`/`renderPromptMessages`（仅 `{{var}}`/`{{>partial}}`，无 JS/条件/循环；缺失/未知 → `INVALID_INPUT`；32 KiB 模板/64 KiB 输出/深度 8）；`defineAgent`/`createAgentFromDefinition`（`instructions`/`instructionsPath`/`prompt` 三选一；model 仅字符串或 HostModel；tools 名称引用；approvals 仅描述元数据；fail-closed；不调用 `createAgent`）；`defineWorkflow`/`workflowDescriptor`（结构步骤、不执行）；`createDefinitionRegistry`/`createAgentRegistry`/`createPromptRegistry`/`resolveAgent`（版本 + CAS、canary 确定性分桶、`byTenant` 仅内存、rollback、多租户、文件注册表 0600/≤1 MiB/无跨进程锁）；YAML/JSON 加载器（≤256 KiB、相对 instructionsPath ≤64 KiB、安全校验）；11 个测试——见[定义与注册表](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/definitions.md)；Eval/Benchmark SDK（`/testing`：`defineEval`/`runEval`/`compareEval`/`formatEvalReport`；离线；judge/baseline 宿主注入；CLI `dsh-app eval`）、A2A 服务端（`/gateway`：Agent Card、JSON-RPC `message/send`/`message/stream`/`tasks/get`/`tasks/cancel`；结构 A2A、非完整规范合规）、MCP 服务端模式（`initialize`/`ping`/`tools/list`/`tools/call`；HTTP + 可选 stdio；工具/Agent-as-tool；审批写不绕过；仅 tools）、OpenAI 兼容端点（`/v1/chat/completions` 非流/SSE+`[DONE]`、function tools 循环、usage；`/v1/responses` 最小；子集、非 OpenAI SDK 测试）+ 可恢复 SSE（单调事件 id、Last-Event-ID 重放后转直播、TTL/maxEvents；内存/进程内、未接入 `/v1/app`）、上下文工程（`createContextPipeline`/`applyContext`/`wrapHostModel`/`createPromptCache`/`createWorkingMemory`/`truncateWithMarker`/`estimateTokens`；工具输出裁剪/证据不可信/工作记忆/提示缓存；仅宿主模型）。详见 [Eval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/eval.md) · [A2A/MCP server](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/a2a-mcp-server.md) · [OpenAI-compatible](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openai-compatible.md) · [Context engineering](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/context-engineering.md)；另含 11 个写入 recipe 契约骨架（SAP/NetSuite/Dynamics/Salesforce/金蝶/用友/钉钉/企微/飞书/Jira/ServiceNow/支付退款，35 个工具；`contract-skeleton`/`verified:false`，未验证真实厂商 API，无密钥/URL）P0 产品化（库在树中、包尚未发布、非生产加固）：MCP HTTP 加固（headers/headerProvider/oauth token、SSRF allowPrivate、redirect error/follow、401/403/429/timeout 映射、按租户/工具 rateLimit、onApproval 钩子；stdio 不变；无 reconnect/OAuth refresh/透明代理/分布式限流）；审批收件箱 `createApprovalInbox`（多级链/SoD/委托不扩权/升级提醒/tick/超时/幂等决定；内存/文件/自定义存储；租户隔离；飞书/钉钉/企微/Slack/Teams/Email 结构化载荷构建器；不是执行器；Studio 收件箱独立）；`createPostgresReceiptStore`/`postgresReceiptStoreSchema`（结构 pool、CAS+lock_timeout、16 KiB 输出、argsHash/requestId 无原始参数、无 pg 依赖）；`createReconcileWorker`（runOnce/pending/close 宿主调用无定时器；null 保持 pending/attempts/backoff；CAS 冲突重试；从不执行/重提交）；`createAuditExporter`（allowlist 字段/redactKeys/过滤/JSON/CSV RFC4180/保留；结构化 Splunk HEC/Elastic bulk/Teams webhook；无 PDF/WORM/持久归档；未对真实 SIEM 验证）；`createGuardrailPolicy`（条件/结果 dual_control/链/SoD/budgets 宿主 usage/simulate/explain/版本 CAS/OPA/Cedar 结构/采购-费用-退款模板）；`createAgentIdentity`（链校验/委托不扩权/服务账号/OIDC/SCIM 结构/RBAC/ABAC/审批权限/租户隔离）；同键不同参数（argsHash → `INVALID_INPUT`，不执行/不覆盖；secret-like keys 排除；旧回执兼容）。测试：guardrails 共 70（17 package + 4 real + 10 inbox + 8 ops + 12 HTTP/Write-Safe + 10 recipes + 9 policy/identity）。详见 [Guardrails package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md)。 与离线 mock ERP 沙箱 `examples/guardrails/mock-erp.mjs`，见 [recipes](guardrails/recipes/README.md)）；`@yuhangwu97/dsh-app-runtime-dsh` 为新的 DSH 运行时包（尚未发布）。
- [开放核心与许可边界](docs/open-core.zh-CN.md)（提案） · [设计伙伴外联工具包](docs/design-partner-outreach.md)（0 个确认伙伴） · 模板别名：`dsh-app init approval` 现生成 `procurement-feishu` 并提示弃用别名；secondary 模板在 stderr 警告并指向主推 3 个；primary 静默；`init --help` 可用（见[模板收敛](docs/template-convergence.md)）。

## 概览

**DSH App SDK** 是构建在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 之上的开源**企业 AI Agent 应用 SDK**。它把模型编排、知识检索、持久会话、六类企业业务连接器、OpenAPI 工具与界面生成、React / Vue 组件、多级人工审批和生产可观测性统一在一套强类型 API 中。

- **一个组合式 API，多种交付方式**：`createApp()` 组合知识、记忆、工具、领域预设与审批，同一实例支持进程内 `run()`、Zod 结构化 `generate()`、实时 `stream()`、HTTP/SSE `app.handler` 以及本机 `dsh-app dev` 调试器（传入本地模块时热重载入口模块的默认导出目标）。
- **多语言与离线验证**：TypeScript、Go 1.22+、Python 3.10+ 均支持进程内直接调用和组合应用 HTTP/SSE 网关；`scripted()` 与 cassette 测试工具可离线跑通应用流程，cassette 也可用真实 DeepSeek/OpenAI 兼容模型录制一次后离线回放。
- **生产级编排与可靠性**：`workflow()` / `workflow({ durable })` 流式工作流、低层 `durableWorkflow` 与 `dag`、多 Agent 团队、可恢复任务、条件工具审批（`approval.required` 谓词，低于阈值直接执行并使用确定性幂等键）、基于 CAS 检查点和回执对账的人工审批，以及多租户隔离、宿主持有凭据、预算/配额、审计和 OpenTelemetry / Prometheus 可观测性。

### 版本状态

- **当前版本为 `0.13.0`**。核心 SDK 0.13.0 已通过 npm 发布；五个伴随包（client、Studio、plugin-kit、runtime-dsh、guardrails）首次 npm 发布待完成，请使用 [GitHub Release v0.13.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) 中的同版本 TGZ。包名、版本和 import 路径一致。
- `0.12.0` 保留了单 Agent、应用、知识与网关 API，并带来：Studio 与 plugin-kit 拆分、18 个根运行时导出（`package.json` 共 61 个 `exports` 条目：根入口 + 15 个子路径（含 `/capabilities`）+ `./package.json` + 44 个白名单 `./internal/<path>.js` 桥接）、能力层（`/capabilities`：原生只读 web、出站通知与工具型 DSH 插件接入）、异步统一 `createApp` 与位置参数 `app.generate`、`workflow({ durable })`、条件工具审批、`DshError`、`dsh.extensions.json` 与 `dsh-app add|test|migrate`、离线测试工具、Node.js 22 宿主支持，以及精简后的核心 npm 包。
- `0.11.0` 及更早版本的根入口更大、Studio 内置在核心包中、浏览器客户端以 Release 归档分发；升级见[迁移指南](docs/migration-0.12-to-1.0.md)（运行 `dsh-app migrate [dir] [--write] [--await]`）。

### 包

6 个 0.13.0 包：核心 SDK 已在 npm；五个伴随包（client、Studio、plugin-kit、runtime-dsh、guardrails）首次 npm 发布待完成（GitHub Release v0.13.0 归档）：

| 包 | 内容 | 安装（`0.13.0`） |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk`（核心） | Agent 运行时、工具、组合应用、知识、审批、网关 API、插件目录/安装/调用、能力层（`/capabilities`：原生只读 web、出站通知、工具型 DSH 插件接入与 `dsh.capabilities.json` 策略、冲突插件工具确定性别名）、试点、本地调试器、`dsh-app` CLI。npm 包仅含 `dist`、`examples/templates`、五份示例清单（`examples/plugins.json`、`examples/community-plugins.json`、`examples/dsh-plugins.json`、`examples/dsh-connectors.json`、`examples/mcp-presets.json`）、`examples/course.mjs`、`skills/dsh-app-sdk/SKILL.md`、`README.md`、`LICENSE`、`llms.txt`；文档、apps 与其他示例留在仓库和官网。 | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0` |
| `@yuhangwu97/dsh-app-studio`（Studio） | 管理控制台、租户/发布服务、连接器设计、模型网关/账本、队列/定时任务/Webhook、企业与生产验收器、员工工作台。工作台不再深层导入 DSH 客户端 UI 源码，改用本地适配的 MIT 片段并提供 `enterprise-web/THIRD_PARTY_NOTICES.md`。发布包含 `dist`、`console`、`enterprise-web`、`README.md`、`LICENSE`。 | `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.12.0.tgz` |
| `@yuhangwu97/dsh-app-plugin-kit`（plugin-kit） | 面向插件作者与 CI 的 `dsh-plugin` CLI 与编程 API：`test`（清单或已安装 profile 校验）、`report`（JSON/Markdown）、`badge`（SVG）、`matrix`（跨 DSH × SDK 版本的自包含 HTML 矩阵）。发布包含 `dist`、`README.md`、`LICENSE`。 | `npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz` |
| `@yuhangwu97/dsh-app-client`（独立浏览器客户端） | 零运行时依赖的 Fetch/SSE 客户端与 React、Vue、Vercel AI SDK 适配器；同时由 `@yuhangwu97/dsh-app-sdk/client` 与 `/vercel` 再导出。`clients/browser/` 作为独立包发布（`0.12.0` 暂通过 GitHub Release tarball 分发）。 | `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.12.0.tgz` |

| `@yuhangwu97/dsh-app-runtime-dsh`（DSH 运行时，**首次 npm 发布待完成**） | `0.13.0` 已发布（首次 npm 发布待完成）：8 个固定 `@deepseek-ai/*@0.3.0-rc.4` 依赖，供 DSH 模式/插件/能力 worker 使用；核心不再自动安装 DSH——需 `npm install @yuhangwu97/dsh-app-runtime-dsh`；核心包 ≤30 MiB 预算（实测 29.4 MiB/30 个包），DSH 模式 ≤750 MiB 预算（实测 748.5 MiB/670 个包）；`<15 MiB` 未采纳（见 docs/size-budget.zh-CN.md）；DSH 模式仍需 Node `^24.22.3 || >=26.13.1`；0.13.0 已包含该拆分（首次 npm 发布待完成）。 |
| `@yuhangwu97/dsh-app-guardrails`（护栏包，**首次 npm 发布待完成**） | `0.13.0` 已发布；该包首次 npm 发布待完成：独立 kernel + MCP 审批代理 + 结构适配器（Vercel AI SDK/Mastra/LangGraph/Dify）；不依赖 DSH/core；仅 fake/结构测试；仍为 26 个错误码、无第 27 个；发布集成待完成——[包指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md)。 |

`0.12.0` 把 Studio 与 plugin-kit CLI 拆出核心包，并同时发布四个包。控制台/企业 API 改为从 `@yuhangwu97/dsh-app-studio` 导入，不再从 `@yuhangwu97/dsh-app-sdk/tooling` 导入；`dsh-app console`、`verify --enterprise`、`verify --production`、`diagnose knowledge*` 与 `init enterprise` 会动态加载 Studio，缺失时输出 `NOT_CONFIGURED` 安装提示（提示安装 `@yuhangwu97/dsh-app-studio`）。插件作者与 CI 使用 `npx --no-install dsh-plugin ...`，见 [plugin-kit 指南](docs/plugin-kit.zh-CN.md)。核心 npm 包不再包含 `docs/`、`apps/`、大部分示例与 `skills/`（仅保留 `skills/dsh-app-sdk/SKILL.md`）；它们保留在 GitHub 仓库与官网，README/`llms.txt`/SKILL 使用绝对 GitHub 链接。

如需从源码构建（同时构建核心、Studio、plugin-kit 与员工工作台；`main` 即发布分支）：

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npx --yes npm@11.21.3 ci --ignore-scripts   # packageManager 固定 npm@11.21.3
npm run build          # = build:core + build:studio + build:plugin-kit + build:web
# 提交前可运行 npm run check:docs 校验 README/llms 的 DSH/Node 版本声明
# 只用核心时：npm run build:core
```

**DSH 运行时拆分（0.13.0）：** 核心不再包含 `@deepseek-ai/*` 可选依赖；DSH 模式、DSH 插件与能力层 DSH worker 需 `npm install @yuhangwu97/dsh-app-runtime-dsh`；生成的 `general`/`enterprise` 模板在 `package.json` 的 `optionalDependencies` 声明 `@yuhangwu97/dsh-app-runtime-dsh`（`0.13.0`），仅宿主模板（含 `procurement-feishu`）不声明（缺失 → `NOT_CONFIGURED` `Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh`）。已发布 `0.12.0` 仍包含可选 DSH 依赖；核心包 ≤30 MiB 预算（实测 29.4 MiB/30 个包；<15 MiB 未采纳 — docs/size-budget.zh-CN.md），DSH 模式 ≤750 MiB 预算（实测 748.5 MiB/670 个包）；DSH Node 范围不变（`^24.22.3 || >=26.13.1`）。

**Node.js 要求：** 所有包在**核心/宿主模式（不启动 DSH 运行时）**下支持 **Node.js 22+**；**DSH 支持的运行时**——`scripted` / DeepSeek / OpenAI 模型、DSH 插件，以及 `dsh-plugin test`/`report`——需要 **Node.js `^24.22.3 || >=26.13.1`**（推荐）。在 DSH 0.3 引擎范围之外的 Node 版本（Node 22、Node 24 低于 24.22.3、Node 25）上，npm 会以 `EBADENGINE` 跳过可选的 DSH 依赖；`dsh-app doctor` 在缺少可选 DSH 时仍可运行（`dshInstalled: false`、`client: null`、`runtime: null`、`profile: 'host'`、`warnings`），并报告 `nodeMinimum`（`>=22`）、`dshNodeMinimum`（`^24.22.3 || >=26.13.1`）、`nodeSupportsDsh` 与 `warnings`。`dsh-plugin badge`/`matrix` 仅读取 JSON 报告，在 Node.js 22+ 即可运行。DSH 0.3 的引擎范围为 `^24.22.3 || >=26.13.1`（Node 25 不支持）。可选的 `@deepseek-ai/*` DSH 依赖固定为 `0.3.0-rc.4`（本次升级时 npm `latest`/`next` 均为该版本）。

## 快速开始

> 下面的安装示例固定使用 `0.12.0`。核心 SDK 来自 npm，Studio、plugin-kit 和独立客户端暂从 GitHub Release 安装。运行 DSH 支持的演示需要 **Node.js `^24.22.3 || >=26.13.1`**（核心 SDK 本身支持 Node.js 22+）。

### 1. 运行采购审批演示（npm 0.12.0）

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.13.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

东仓需要 8 件，西仓库存不足，Agent 核对报价与预算后，经采购和财务审批生成申请 **`PO-001`**。运行 `npm start -- lost-reply` 模拟调拨后断线：台账显示 `writeCalls: 1`、`receiptQueries: 1`，Agent 查询原回执而不是重复写入。更多场景见[补货指南](docs/replenishment.md)。

<details>
<summary>其他入门方式</summary>

**办公智能体**（HR、财务、库存、采购、销售、工单）：

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.13.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
```

**已有 Node.js 项目**：安装 SDK 并启动[本地调试器](docs/dev-tools.md)。

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.13.0
npx --no-install dsh-app dev
```

**已有网关**：在前端项目安装同版[独立浏览器客户端](docs/light-client.md)（也可从 GitHub Release 下载同版 tarball）。

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

[补货 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) · [办公 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) · [企业工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)

</details>

### 2. 用 `createAgent` 构建单 Agent（0.12.0）

`createAgent` 是 Layer 1 API：宿主提供指令与工具，单模型运行，无需网关。0.12.0 新增 `instructions`、`model: 'deepseek'` / `'deepseek-<name>'` 简写、可选 `who`（默认 `{ tenant: 'local', user: 'local' }`）、`agent.stream()` 与 `agent.generate()`，并继续支持 `{ script: scripted(...) }` 离线模型与模型对象。以下代码与 [README.md 五行示例](README.md) 一致：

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
  model: 'deepseek', // 服务端读取 DEEPSEEK_API_KEY；测试用 scripted(...)
})
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

- `agent.stream(input, { who?, signal? })` 产出 `run.start`、文本/工具等运行时事件、`usage`、`run.finish` 或 `run.error`。
- `agent.generate(input, { output, who?, signal? })` 返回 `{ ...result, data }`；输出无效时抛 `INVALID_OUTPUT`，不会重试工具。
- 服务中从已验证会话传入 `who`（`agent.run(input, who)`），并在工具的 `authorize` 中校验租户、用户、资源与参数。
- `0.11.0` 及更早版本使用对象模型（如 `{ apiKey: process.env.DEEPSEEK_API_KEY }`）且 `who` 必填；升级见[迁移指南](docs/migration-0.12-to-1.0.md)与 [Node.js 指南](docs/node-api.zh-CN.md)。

### 3. `createApp`：一次定义，进程内与 HTTP/SSE 复用（`/app`）

`createApp` 是**异步、统一**的工厂：单操作、组合和集成/预设配置都返回同一个 `DshApp`（`handler`、`run`、`generate`、`stream`、`streamText`、`approvalStatus`、`resume`、`listen`、`close`）。组合/集成应用还接受 `extensions`（`dsh.extensions.json` 路径或选项对象）。`app.generate` 使用位置参数 `(session, input, { output, ...options })`：

```ts
import { createServer } from 'node:http'
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  tenant: 'shop',
  authenticate, // 宿主会话解析 -> { tenant, user } | null
  model,        // 宿主持有的 DeepSeek / OpenAI 兼容模型，或离线 scripted()
  instructions: 'Answer using order data and return policy; never promise refunds.',
  knowledge: [{ id: 'returns', revision: '7', markdown: 'Items can be returned within 7 days of delivery.' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: input }),
  tools: [lookupOrder],
})

// 1) 带引用、工具回执与用量的回答
const reply = await app.run(session, 'Can I still return order A41?', { thread: 'returns-41' })

// 2) 经 Zod 校验的结构化业务对象
const structured = await app.generate(session, 'Can I still return order A41?', {
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})

// 3) 同一实例挂载到 HTTP/SSE（POST /v1/app）
createServer(app.handler).listen(8787, '127.0.0.1')
```

浏览器端（`/client`）使用零依赖 Fetch/SSE 客户端（仅业务 Bearer 令牌，不接触模型密钥）：

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
}
```

Vercel AI SDK 的 `useChat` 适配器从 `@yuhangwu97/dsh-app-sdk/vercel` 导入 `createDshTransport`。受保护的 SSE 请求可先发送状态、进度与心跳，权限与证据复核通过后才发送正文与引用。[组合应用指南](docs/composed-app.md) · [运行时事件](docs/runtime-events.md) · [React / Vue 聊天组件与审批收件箱](docs/chat-ui.md)

### 4. 添加社区插件、Skill 与 MCP 服务器（0.12.0）

在 `dsh.extensions.json` 中一次声明已审核的 Skill、插件与 MCP 服务器，再加载到 Agent 或预设应用。`dsh-app add` 命令与 `dsh.extensions.json` 自 `0.12.0` 起提供：

```sh
npx --no-install dsh-app add skill ./skills/returns
npx --no-install dsh-app add mcp https://mcp.example.com/mcp --tools lookup_order --id orders
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # 审核后再用 --trust
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust --config dsh.extensions.json   # 同时登记到扩展配置
```

`createAgent({ extensions })` 在加载失败后不会缓存失败，下次调用会重试（成功后缓存）；`createApp` 的非预设组合配置也接受相同的 `extensions` 值（单操作 `mode` 配置会拒绝该字段），在组合前合并 tools/skills/plugins；扩展 Skill 会加入提示词指令，需关闭 `publicText`。`add plugin --trust --config <file>`（或 `--config=<file>`）在安装成功后将固定插件登记到 `dsh.extensions.json`，遇到重复 ID/来源/工具或无效配置会失败关闭而不写入；`--dry-run --config` 只校验不写入。`add mcp` 在写入前拒绝跨服务器的本地工具名冲突与无效的现有配置；MCP 的 `cwd` 相对配置文件目录解析；MCP 连接与工具调用支持 `AbortSignal`；MCP SDK 仅在使用 MCP 扩展时惰性加载。

```js
import { loadExtensions } from '@yuhangwu97/dsh-app-sdk'

const { skills, plugins, tools } = await loadExtensions('./dsh.extensions.json')
// 或：createAgent({ extensions: './dsh.extensions.json', model: 'deepseek' })
```

`dsh.extensions.json` 支持 `version: 1`、`skills`、`plugins`、`manifests` 与 `mcp`（未知键失败关闭）；相对路径相对配置文件解析。JSON 无法表达宿主函数或自定义授权，编程式 `tools` 仍写在代码中。完整说明：[DSH 插件](docs/dsh.md#中文说明)、[加载扩展](docs/app-extensions.md)、[MCP](docs/mcp.md#中文说明)、[迁移指南](docs/migration-0.12-to-1.0.md)。

### 5. 错误处理与离线测试（0.12.0）

SDK 失败统一为 `DshError`（`AppError` 是它的别名）：带稳定 `code`、`hint`、`docUrl`、`retryable` 与 HTTP `status`（以及可选 `requestId`、`cause`），共 **26 个错误码**（20 个 SDK 码 + `UNAUTHORIZED`、`NOT_FOUND`、`METHOD_NOT_ALLOWED`、`BODY_TOO_LARGE`、`UNSUPPORTED_MEDIA_TYPE`、`TIMEOUT` 6 个 HTTP 边界码）；`DSH_ERROR_CODES`、`DSH_ERROR_DEFAULTS`、`isDshErrorCode()` 从 `/contracts` 导出，浏览器客户端的 `ClientError` 继承 `DshError`。请根据 `code`/`retryable` 分支，不要把上游原始错误暴露给调用方。详见[错误处理](docs/errors.zh-CN.md)。

`@yuhangwu97/dsh-app-sdk/testing` 提供离线测试工具（六个运行时导出）：

| 导出 | 用途 |
| --- | --- |
| `cassetteModel(file, options?)` | 记录或回放模型步骤（宿主模型/步骤或真实 DeepSeek/OpenAI 兼容模型）；默认 `mode: 'replay'`，`{ mode: 'record', upstream }` 录制，`'auto'` 已有则回放否则录制；`upstream` 可为宿主模型/步骤、`'deepseek'`/`'deepseek-<name>'`（读取 `DEEPSEEK_API_KEY`）或 OpenAI 兼容的 `{ protocol: 'openai', baseURL, name, apiKey? }` 模型 |
| `recordModel(file, upstream)` / `replayModel(file)` | 录制 / 回放的快捷方式（等价于对应 `cassetteModel` 模式）；用真实模型录制一次后可用 `replayModel` 离线、无密钥回放 |
| `expectToolCall(name)` | 断言已完成运行的宿主回执包含指定工具；缺少时抛 `MISSING_RECEIPT` |
| `scripted(...steps)` / `frames` | 确定性脚本模型与 SSE 帧辅助 |

Cassette 是宿主模型（`protocol: 'host'`）：仅支持宿主模式 Agent，不能配合 DSH 插件；只保存模型输出（`{ version: 1, steps: [...] }`，1–10,000 步，最大 1 MiB），回放按顺序匹配、不重查提示词或工具，因此请用 `expectToolCall` 断言回执。录制错误：无效/脚本/未知 `upstream` 为 `INVALID_INPUT`，缺少 DeepSeek 密钥为 `NOT_CONFIGURED`，取消为 `ABORTED`，供应商/网络失败为 `MODEL_UNAVAILABLE`，响应格式错误为 `INVALID_OUTPUT`。`dsh-app test [pattern] [--json]` 发现并运行 `**/*.agent.test.{mjs,js,ts}`，stdout 输出单个 JSON 结果 `{ ok, files, pattern?, hint? }`，测试输出走 stderr。详见[离线测试](docs/testing.zh-CN.md)。

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

// lookup: 与上文相同的 tool()
const agent = createAgent({ tools: [lookup], model: cassetteModel('./orders.cassette.json') })
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(result)
```

## 核心开发体验（0.12.0）

### 工作流：`workflow()` 与 `workflow({ durable })`

同一个流式构建器覆盖进程内只读流程与持久化运行：

- **`workflow()`**（根导出，进程内）：`.step(fn)` / `.step(name, fn, options?)`（名称会校验但不用于标识，持久化选项被忽略）、`.parallel(tasks, { concurrency?, name?, idempotent? })`、`.branch(test, onTrue, onFalse, { name?, idempotent? })`、`.run(input, who, signal?)`。不写检查点、不重试、不因审批挂起；普通 `workflow()` 上调用 `.approval(...)` 抛 `NOT_CONFIGURED`（提示 `approval requires workflow({ durable })`）。
- **`workflow({ durable: { name, version, store, authorize?, authorizePending? } })`**：在相同流式 API 上增加持久化、审批门、显式重试与回执对账：
  - `.step(fn)` 自动命名 `step_<n>`；`.step(name, fn, { idempotent?, reconcileOnError?, readReceipt? })`；
  - `.parallel(tasks, { concurrency?, name?, idempotent? })` / `.branch(test, onTrue, onFalse, { name?, idempotent? })` 作为复合步骤（默认名 `parallel_<n>` / `branch_<n>`，`idempotent` 默认 `false`）；
  - `.approval(name, authorize)`：谓词签名 `(value, review)`，`review` 为 `{ name, version, runId, owner, reviewer, decision, step }`，重启后会重新校验；
  - `.run(input, who, signal?)` 自动生成 UUID 运行 ID，返回 `{ runId, status, step, attempt, retryable?, output? }`（仅 `completed` 时含 `output`）；`.start(runId, input, owner, signal?)`、`.resume`、`.review`、`.retry`、`.reconcile`、`.status`、`.result` 与 `durableWorkflow` 同签名；
  - 默认 `authorize` 只允许 `owner.tenant === 'local'`，真实租户请显式传入；语义委托给 `durableWorkflow`（原子 CAS 状态转换、计划哈希、不自动接管或重试、`readReceipt`/`reconcile`、重启后复核审批人），最多 32 个节点。
- **`durableWorkflow` 与 `dag`** 仍从 `@yuhangwu97/dsh-app-sdk/orchestration` 导出，作为低层/高级 API（现有代码无需改动）；新的构建器类型 `DurableWorkflowBuilder`、`DurableConfig`、`DurableRunResult`、`DurableStepOptions`、`DurableApprovalReview`、`DurableParallelOptions`、`DurableBranchOptions` 也从 `/orchestration` 导出。

完整说明与示例：[工作流](docs/workflow.zh-CN.md) · [持久化流程](docs/durable.md#中文说明) · [依赖图（高级）](docs/dag.md#中文说明) · [审批检查点](docs/checkpoint.zh-CN.md) · 示例 `examples/workflow.mjs`、`examples/durable.mjs`。

### 工具审批：条件执行、别名与确定性键

`tool({ approval })` 的 0.12.0 统一：

- **`required`**（默认 `true`）：可写 `true` 或谓词 `(input) => boolean | Promise<boolean>`；谓词在 `authorize`/`checkAccess` 之后对已解析且不变形的快照求值，且**只在首次调用**时求值（finalize、`approvalStatus`、`resume`、`reconcile` 不会再求值）；抛错或返回非布尔 → `INVALID_INPUT`。只接受 `true` 或函数。
- **`required` 返回 `false`**：在配置了 `approvals` 的作用域中，完成 `prepare`/`authorize`/`checkAccess` 后直接执行写入——不写持久化记录、不挂起；输出按 schema 校验并限制 64 KiB；返回投影输出，并在 `requiredTools` 中计为已完成回执；使用确定性 `idempotencyKey = sha256(JSON.stringify([tenant, scope, tool, canonicalArgs]))`（`canonicalArgs` 递归按键排序；`scope` 为 `approvals.name`，无审批时为工具名）和 UUIDv4 形状的 `runId`（由 `['direct-run', tenant, scope, tool, canonicalArgs]` 派生）。**没有审批宿主**时，`required: false` 同样在 `authorize`/`checkAccess` 与输出校验后直接执行；`required: true`（或省略）仍以 `NOT_CONFIGURED`（`approval`）拒绝直接调用。
- **摘要文本**：`summary` 为规范名，`message` 保留为别名，**二选一**；非空字符串或基于已校验输入的函数，最多 2048 字符，对申请人可见，按纯文本展示。
- **回执查询**：在顶层 `readReceipt`、`approval.reconcile`、顶层 `reconcile` 中**三选一**，签名相同 `(context: ApprovalContext) => { status: 'completed', output } | { status: 'failed' } | null`；没有 `approval` 时顶层 `readReceipt`/`reconcile` 被拒绝，`approval` 内写 `readReceipt` 也被拒绝。
- **规划路由**：自定义 `approvals.router.plan` 必须同时显式声明 `planRoute`；只提供 `plan` 而缺少 `planRoute` 返回 `INVALID_INPUT`（旧的隐式 `replenishStock` 回退已移除）。内置补货预设自行绑定 `replenishStock` 路由，普通审批工具无需规划路由。
- 审批参数须可无损 JSON 往返；申请人/审批人必须同租户且不同用户；`execute(input, ctx)` 收到 `principal`、`runId`、`idempotencyKey`、`signal` 与 `checkAccess()`；业务服务须原子校验并按幂等键写入与保存回执。

示例运行：`node examples/tool-approval.mjs auto|approve|reject|lost-reply`（`auto` 低于阈值直接执行；其他路径由独立审批人审批；`lost-reply` 按原单对账）。详见[工具级人工审批](docs/tool-approval.md)（中文）与 [Tool approval (EN)](docs/tool-approval.en.md)。

### `dsh-app` CLI 速查

| 命令 | 说明 |
| --- | --- |
| `dsh-app doctor [--json]` | 检查环境；无需可选 DSH 即可运行，输出 `nodeMinimum`、`dshNodeMinimum`、`nodeSupportsDsh`、`warnings` 及 `dshInstalled`/`client`/`runtime`/`profile` |
| `dsh-app dev [./debug.mjs]` | 本机环回调试器；传入本地入口模块时监视并热重载其默认导出目标（同一 origin/令牌；stderr 输出重载/失败提示；失败保留旧目标；仅入口模块重载；离线模式不变） |
| `dsh-app add plugin <包[@版本]\|github:owner/repo> --dry-run\|--trust` | 解析并预览/安装固定版本社区插件并探测工具 |
| `dsh-app add skill <路径>` / `add mcp <url\|command> [--id] [--tools]` | 校验并原子更新 `dsh.extensions.json` |
| `dsh-app test [pattern] [--json]` | 发现并运行 `**/*.agent.test.{mjs,js,ts}` |
| `dsh-app migrate [dir] [--write] [--await]` | 0.12 → 1.0 导入与 `await createApp` 迁移 codemod，同时把 Studio 符号从根/`/tooling` 改写到 `@yuhangwu97/dsh-app-studio` |
| `dsh-app plugins verify\|report <manifest\|--profile dir>` | 核心内置插件校验与兼容性报告（`--json`/`--markdown`），与 plugin-kit 共用引擎 |
| `dsh-app init <模板> <dir>` | 脚手架；`init enterprise` 需要 Studio（0.12.0 起）；`pilot`/`plugins`/`business`/`openapi` 见 `dsh-app --help` |
| `dsh-app console --demo\|--studio`、`verify --enterprise\|--production`、`diagnose knowledge\|knowledge-access` | 需要 `@yuhangwu97/dsh-app-studio`；缺失时报 `NOT_CONFIGURED` 并提示安装 |

## 架构与子路径导出

<p align="center"><a href="docs/architecture.md"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK 架构总览：三语言客户端、受信宿主运行时与企业资产"></a></p>

- **客户端层**：TypeScript（含 `@yuhangwu97/dsh-app-client` 浏览器客户端与 React/Vue/Vercel 适配器）、Go 1.22+、Python 3.10+ 或 OpenAPI 3.1，仅用业务会话令牌调用，不持有模型密钥。
- **核心层（受信宿主运行时与多租户网关）**：持有 OIDC/目录身份校验、配额、预算、HMAC 审计、`createApp`/预设/会话/多级审批/任务 workers，并通过临时 `127.0.0.1` 回环代理隔离零凭据的 DSH 子进程。
- **资产层**：HR/ERP/WMS 连接器（`defineConnector`/`openapi()`）、PostgreSQL `FORCE RLS` + `pgvector`、Dify/RAGFlow、DeepSeek/OpenAI 兼容/vLLM/Ollama 模型、MCP、Agent Skills 与 DSH 插件。

核心 `src/` 按 **5 层单向依赖**组织：**203 个源文件、938 条内部导入、0 跨层违规、0 循环依赖**（`npm run check:layers` 在 CI 强制）。能力层（`src/capabilities`，17 个文件）是 L3c；`/capabilities` 导出原生只读 web、出站通知、工具型 DSH 插件接入、写审批（策略 `approval` + 运行时 `approval`/`policyStore`/`quota`/`audit`）、企业策略存储（文件/内存/PostgreSQL CAS、`postgresHaPool`/Patroni、刷新 TTL、失败关闭）、按租户配额、审计事件、`examples/dsh-connectors.json` + `dsh-app connectors list`（7 个 DSH profile 级连接器）、`examples/mcp-presets.json`（20 个仅文档 P3 预设）及 `dsh.capabilities.json` 策略。`studio/`（`@yuhangwu97/dsh-app-studio`，70 个源文件）与 `plugin-kit/`（`@yuhangwu97/dsh-app-plugin-kit`，4 个源文件）是仓库内的兄弟包，不在层守卫扫描范围内：Studio 仅通过白名单内的 44 个 `@yuhangwu97/dsh-app-sdk/internal/<path>.js` 桥接使用核心（无通配符），plugin-kit 仅使用核心公开入口与 `/tooling` 导出；核心 `src/` 不静态导入两个兄弟包（CLI 对 Studio 使用动态加载）。`@deepseek-ai/*` 裸导入只允许出现在 `src/runtime/dsh-adapter/**` 与 `src/native.ts`。

**根入口恰好 18 个运行时导出**（另有精选类型）：`AppError`、`askKnowledge`、`createAgent`、`createAgentTeam`、`createApp`、`createMemory`、`DshError`、`identity`、`loadDshPlugin`、`loadExtensions`、`loadSkill`、`markdownKnowledge`、`mcpTool`、`memoryCheckpointStore`、`textKnowledge`、`tool`、`workflow`、`z`。`AppError` 是 `DshError` 的别名。其余符号都在子路径或 Studio/plugin-kit 包中。

`package.json` 的 `exports` 共 61 个条目：根入口、15 个核心子路径 barrel（含 `/capabilities`）、`./package.json`，以及**仅供 Studio 编译产物使用、显式列出 44 个、非公开 API** 的 `./internal/<path>.js` 白名单（不再有 `./internal/*.js` 通配符，任意内部路径不可达）。

| 子路径 / 入口 | 层级或包 | 典型内容 |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk`（根） | 根入口 | 18 个运行时导出：单 Agent、`createApp`、工具、知识、团队、记忆、扩展加载、`workflow`、`DshError`、`z` |
| `/app` | 应用入口 | `createApp`（`DshApp`）、`openapi`、`loadExtensions`、`createAppTasks`、`evaluateApp`、`compareAppEvaluations`、预设与办公能力 |
| `/client` · `/vercel` | 前端入口 | `createClient`、`createReactChat`、`createVueChat`、`createTaskClient` / `createDshTransport` |
| `/contracts` | L0 | 共享类型、`DshError` 错误码与默认值（`DSH_ERROR_CODES`、`DSH_ERROR_DEFAULTS`、`isDshErrorCode`）、身份/存储/网关契约 |
| `/runtime` | L1 | Agent 运行时、工具、模型、MCP、Skills、DSH 插件加载（`loadPlugins`、`loadApprovedPlugins`） |
| `/orchestration` | L2 | `workflow`、`workflow({ durable })` 及持久化类型、低层 `durableWorkflow`、`dag`、`createAgentTeam`、`approvalCheckpoint`、`memoryCheckpointStore`、工具审批辅助 |
| `/knowledge` | L2 | 检索、Dify/RAGFlow、增量同步、评测与引用校验 |
| `/connectors` | L2 | `defineConnector`、`openapi`、`readConnector`、业务工具、飞书/Gitea/PostgreSQL 视图连接器、原生 web/notify 能力包（`webTools`、`createNotifier`、`notifyChannel` 等，另由 `/capabilities` 重新导出） |
| `/capabilities` | L3c | 能力层：`createCapabilityRuntime`、`nativeWebProvider`、`dshPluginProvider`、策略辅助（`readCapabilityPolicy`、`writeCapabilityPolicy`、`enableCapabilityTool` 等）、`capabilitiesCommand`、web/notify 能力包与类型；`dsh-app capabilities list\|tools\|call\|enable\|disable` |
| `/postgres` | L2 | PostgreSQL `FORCE RLS` 存储适配器（`postgresKnowledge`、`postgresCheckpointStore` 等） |
| `/governance` | L3 | 组织权限、预算/配额、审计日志、模型成本账本、会话记忆、OpenTelemetry / Prometheus |
| `/gateway` | L3 | 多租户网关、`createHttpHandler`、`oauthIntrospection`、`/healthz` `/readyz` `/metrics`、审批收件箱/任务/会话 |
| `/tooling` | L4 | 插件目录/搜索/安装/调用/批量、插件校验与报告（`verifyPluginManifest`、`pluginReport`、`pluginReportMarkdown`、`pluginEnvironment` 等）、试点、本地调试器、`add`/`migrate` 命令 |
| `/testing` · `/native` | 专用入口 | 离线测试工具（`scripted`、`cassetteModel`、`recordModel`、`replayModel`、`expectToolCall`、`frames`）/ 上游原生 DSH 再导出 |
| `./internal/<path>.js`（44 个白名单条目）· `./package.json` | 兄弟包桥接 / 元数据 | `internal` 仅供 Studio 编译后导入使用，**不是公开 API**；白名单之外不再可导出；`package.json` 可供工具读取版本 |

详见 [架构与 ADR](docs/architecture.md)（含中文概览）· [可观测性与健康探针](docs/observability.md) · [贡献指南](CONTRIBUTING.md)。

### 三语言 SDK 与浏览器传输

| 能力 | TypeScript 宿主 / 浏览器客户端 | Go 1.22+ / Python 3.10+ |
| --- | --- | --- |
| 本地 Agent 与组合应用 | Node.js 进程内 Agent（DSH / `host` 模型）与 `/v1/app` HTTP/SSE | 进程内 Agent 与 `/v1/app` 客户端（JSON/SSE） |
| 任务 HTTP API | `start`、`status`、`cancel`、`result`，以及客户端 `watch` | Go/Python SDK 支持四个 HTTP 动作 |
| 审批收件箱 | `/v1/inbox` 服务端与 TS 客户端 | Go/Python SDK 支持列表、查原单、审批/核单、转交、撤回 |
| 会话 HTTP 契约 | `/v1/conversations` 客户端 | Go/Python SDK 支持 `list`/`read`/`send`/`answer`/`cancel`/`review`、多语言表单与可选业务卡片 |
| 进程内与持久化工作流 | `workflow()` / `workflow({ durable })`；低层 `durableWorkflow`、`dag()` | `Workflow` + `Parallel` + `NewDurableWorkflow` / `durable_workflow` |
| React / Vue 组件 | 由 TypeScript 浏览器客户端提供 | — |

Go/Python 版本独立于 npm 发布；请使用同一 `0.12.0` 发布版本（或同一提交）的客户端与网关。会话与卡片见[客户端兼容性](docs/client-compatibility.md#中文说明)；Go/Python 示例见 [Go SDK](clients/go/README.md)、[Python SDK](clients/python/README.md)；其他语言使用 [HTTP 契约](docs/http.md#中文说明)。

## 企业控制台与工作台（Studio 包）

核心 SDK 不含前端组件。需要可视化管理控制台或可定制的员工工作台时，把独立的 `@yuhangwu97/dsh-app-studio` 与核心同版本安装（Studio `0.12.0` 暂从 GitHub Release 安装）：

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
```

- **企业管理控制台（Enterprise App Studio）**：画布编排、应用市场、知识检索、队列、定时任务、Webhook、OIDC/API Key 管理。发布包提供 `console/`、`dist/`；生成的企业项目里有 `npm run studio`，或安装 Studio 后运行 `npx --no-install dsh-app console --studio`。
- **企业知识工作台（Knowledge Workbench）**：可定制的 React 18 员工检索与问答起始模板，资产在 Studio 的 `enterprise-web/`，模板代码在仓库 [`examples/templates/enterprise.mjs`](examples/templates/enterprise.mjs)。
- **工作空间 ZIP**：[dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)）用于本机一键体验。

以下 `dsh-app` 命令需要 Studio 已安装：`console`、`verify --enterprise`、`verify --production`、`diagnose knowledge|knowledge-access`、`init enterprise`。缺失时 CLI 返回 `NOT_CONFIGURED`，并给出安装提示（如 `console requires @yuhangwu97/dsh-app-studio. Install the Studio package: npm install @yuhangwu97/dsh-app-studio`）。`init enterprise` 需要完整的 Studio 安装（含 `enterprise-web` 资源，0.12.0 或更新版本），生成的项目通过本地归档（`file:./dsh-app-studio-0.12.0.tgz`）固定 Studio，请保留该归档；`doctor`、`dev`、`test`、`migrate`、`add ...`、`plugins ...`、`pilot` 与其他 `init` 模板只需核心包。

```sh
# 先在父项目安装核心与 Studio（0.12.0），再生成企业工作台
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
npx --no-install dsh-app init enterprise my-service
cd my-service && npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

打开 `http://127.0.0.1:18874/#market`，选择示例租户 A 管理员，在画布试运行、发布并从「发布中心」打开员工页。演示使用合成数据，退出进程后清空；不要输入真实资料或对外开放端口。持久化部署见 [Docker 部署指南](docs/studio-deploy.zh-CN.md)（`npm run setup`、`npm run deploy`、`npm run stop`）；生产验收见[企业验收](docs/verification.md#中文指南)、[生产检查](docs/production.md)；Studio 拆分与安装细节见 [Studio 包指南](docs/studio-package.zh-CN.md)与 [Studio 中文指南](docs/studio.zh-CN.md)。

## 插件作者与 CI：plugin-kit

`@yuhangwu97/dsh-app-plugin-kit`（`0.12.0`，暂从 GitHub Release 分发）提供 `dsh-plugin` CLI 与编程 API，复用核心 `dsh-app plugins verify|report` 的同一校验引擎，并增加报告文件、徽章与兼容矩阵：

```sh
dsh-plugin test <manifest.json | --profile <dir>> [--json] [--report <file>]
dsh-plugin report <manifest.json | --profile <dir>> [--json | --markdown] [--output <file>]
dsh-plugin badge <report.json> [--label <text>] [--output <file>]
dsh-plugin matrix <report.json... | --dir <dir>> [--output <file>]
dsh-plugin --help
```

- `test`：校验清单（或 `sdk-minimal` profile），在本地 DSH 子进程中逐个加载插件、运行声明的探针并检查组合集合；默认打印 `PASS`/`FAIL` 摘要（`--json` 为紧凑 JSON），`--report <file>` 以原子写入额外保存报告（即使失败也会写），报告不 ok 时退出码 `1`。
- `report`：默认输出格式化 JSON，`--json` 输出紧凑 JSON，`--markdown` 输出 Markdown（二者互斥）；`--output` 原子写入文件而不打印；报告不 ok 时退出码 `1`。
- `badge`：由报告生成确定性 shields 风格 SVG（左侧 `--label`，默认 `dsh-app-sdk`；右侧 `verified` 绿色或 `not verified` 红色；XML 转义；无脚本/外部资源）。
- `matrix`：把一份或多份 `schemaVersion: 1` 报告渲染为自包含静态 HTML（行 = 插件 `package@version` + id，列 = `SDK <sdk> · DSH <client>` 或 `client / runtime`，单元格为 PASS/FAIL、失败码与工具/上下文计数；仅内联 CSS、无脚本/链接/外部资源，全部转义、顺序确定；`--dir` 读取目录下所有 `schemaVersion: 1` 报告 JSON 并跳过其他 JSON）。
- 报告（`schemaVersion: 1`）顶层含 `sdk`、`node`、`platform`、`arch`、`client`、`runtime`、`nodeMinimum`（`>=22`）、`dshNodeMinimum`（`^24.22.3 || >=26.13.1`）、`nodeSupportsDsh`、可选 `warnings`、`profile: 'sdk-minimal'`、`ok`、`plugins[]`（`index`、`id`、`package`、`version`、`ok`、`code`、`toolCount?`、`verifiedTools?`、`contextChecks?`；非法条目为 `{ index, ok: false, code: 'INVALID_MANIFEST' }`）与 `combined`（非法条目导致 `SKIPPED_INVALID_MANIFEST`）；常见码：`PASS`、`INVALID_MANIFEST`、`SKIPPED_INVALID_MANIFEST`、`INVALID_INPUT`、`PLUGIN_CAPABILITY_MISSING`、`UNEXPECTED_TOOL`、`MISSING_RECEIPT`、`CHECK_FAILED`。错误以单行 JSON 输出到 stderr，退出码 `0`/`1`。
- **与核心 `dsh-app plugins verify|report` 的区别**：同一引擎、同一报告 schema，核心命令继续保留且输出不变；plugin-kit 额外提供原子 `--report`/`--output` 文件、`badge`、`matrix` 与 `runTests`/`makeReport`/`renderBadgeSvg`/`renderMatrixHtml` 编程 API。`dsh-app plugins verify|report` 适合应用项目内校验插件；`dsh-plugin` 适合插件仓库与 CI 产物。
- **Node 与信任边界**：`badge`/`matrix` 仅读报告 JSON（Node.js 22+）；`test`/`report` 启动 DSH 子进程（Node.js `^24.22.3 || >=26.13.1` 与已安装的可选 DSH 包）。校验会在 DSH 子进程中执行第三方插件代码，**不是沙箱或安全认证**：先审核插件源码与清单，在容器或隔离 CI 中运行，不提供生产密钥，并假定插件可访问其子进程可触及的文件与网络。
- **演示**：`examples/plugin-kit/calculator.json`（`dsh-plugin-calculator@0.2.1`，`evaluate_expression` 探针 `17*23` → `17*23 = 391`）与 `clock.json`（`dsh-message-datetime@0.1.3`，仅上下文）及生成的 `reports/*.json`、`badges/*.svg`、`matrix.html`；再生命令见 [examples/plugin-kit](examples/plugin-kit/README.md)。

完整 CLI/报告 schema/CI 片段/安全说明见 [plugin-kit 指南](docs/plugin-kit.zh-CN.md)。核心侧的插件兼容性与清单格式见 [插件兼容性报告](docs/plugin-compatibility.zh-CN.md)、[插件 API](docs/plugin-api.zh-CN.md)、[内置插件](docs/plugin-catalog.md)、[开发插件](docs/plugin-development.md#中文说明)；核心 CLI 的 `dsh-app plugins verify|report` 仍可用于应用内校验。

## 升级与迁移

`0.12.0` 已在 GitHub Release 提供四个包的归档，核心 SDK 已发布到 npm。从 `0.11.0`（或更早的 0.12 预览版）升级时，请以[迁移 0.12 → 1.0](docs/migration-0.12-to-1.0.md)为准：根入口收缩为 18 个运行时导出、其余符号移到子路径、Studio 拆到 `@yuhangwu97/dsh-app-studio`、`createApp` 异步统一、`app.generate` 使用位置参数、错误统一为 `DshError`、扩展配置改用 `dsh.extensions.json`，以及自定义 `approvals.router.plan` 需要显式 `planRoute`。升级工具：

```sh
npx --no-install dsh-app migrate [dir] [--write] [--await]
```

`dsh-app migrate` 会拆分根导入到子路径、把 Studio 符号（包括来自核心 `/tooling` 的导入）改写到 `@yuhangwu97/dsh-app-studio`、按需改写未 `await` 的 `createApp(...)` 调用；`--await` 要求调用方为 async 或模块顶层。`workflow({ durable })`、条件工具审批、`DshError`、测试工具、plugin-kit 与 Node.js 22 宿主支持是 `0.12.0` 的增量能力，详见上方各节与 [CHANGELOG](CHANGELOG.md)。

## 深入集成速查

| 业务问题 | 相关能力与文档 |
| --- | --- |
| 制度修订后，如何让员工只查到有权查看的新版本？ | [导入企业资料](docs/documents.md#中文指南) · [增量同步](docs/sync.md#中文指南) · [混合检索与评测](docs/retrieval.md#中文指南) |
| 报销制度引用正确，如何发现金额结论算错了？ | [答案与业务规则校验](docs/answer-validation.md#中文说明) · 示例 `examples/expense-policy.mjs` |
| 如何把复杂任务拆给多个 Agent 并行处理？ | [会话记忆](docs/memory.md#中文指南) · [专家委派](docs/agent-team.md#中文说明) · [依赖图（高级）](docs/dag.md#中文说明) |
| 审批等待期间服务重启，如何无缝恢复？ | [持久化工作流](docs/durable.md#中文说明) · [PostgreSQL 存储](docs/postgres.md) |
| 审批后下游超时或批量同步中断，如何避免重复写入？ | [核对下游回执](docs/durable.md#中文说明) · [业务回执连接器](docs/business-receipt-connector.md) · [增量同步](docs/sync.md#中文指南) |
| 如何控制租户访问范围、模型用量与线上可观测性？ | [网关契约](docs/gateway-api.md) · [配额](docs/quota.md#中文指南) · [模型用量](docs/model-usage.md) · [可观测性](docs/observability.md#中文说明) |
| 企业知识源（Dify / RAGFlow / MCP / Skill）如何接入？ | [Dify 与 RAGFlow](docs/rag.md#中文说明) · [MCP](docs/mcp.md#中文说明) · [Agent Skills](docs/skills.md#中文说明) · [接入已有企业资产](docs/integrations.md#中文说明) |
| 已有业务系统如何映射为业务工具/连接器？ | [OpenAPI 工具](docs/openapi-tools.md) · [业务连接器](docs/connectors.md) · [连接器映射](docs/connector-mapping.md) |
| 如何验证模型、负载与发布前状态？ | [模型验证](docs/live-evaluation.md) · [负载记录](docs/app-load.md) · [生产检查](docs/production.md) · [上线清单](docs/sdk-rollout.md) |
| Go / Python 或其他语言如何接入？ | [Go SDK](clients/go/README.md) · [Python SDK](clients/python/README.md) · [HTTP 契约](docs/http.md#中文说明) · [客户端兼容性](docs/client-compatibility.md#中文说明) |

## 部署、安全与验收

- **隔离边界**：宿主持有模型密钥、数据库连接与业务工具，DSH 子进程通过临时回环代理调用宿主工具；默认禁用 DSH 内置 Shell/文件系统工具并校验首轮工具清单；请求全链路多次 TOCTOU 复核与引用重载；PostgreSQL `FORCE RLS` 按租户/用途拆分非特权账号；严格 Zod 输入/输出校验与固定错误码；非幂等写操作的原子 CAS 审批与下游回执对账。
- **部署方责任**：第三方 JS 插件（`--trust`、`dsh-plugin test|report`）会在 DSH 子进程中以该进程的操作系统权限运行，需先审核源码并在独立租户容器内隔离（互不信任的插件之间无沙箱）；网络出口、TLS、真实 IdP/SSO、密钥轮换、模型商硬预算上限、异机备份恢复与跨节点限流均由部署环境负责并单独验收。详见 [安全策略](SECURITY.md)、[隔离测试](docs/isolation-check.md)、[生产检查](docs/production.md)、[企业部署](docs/enterprise.md#中文说明)。
- **上线验收**：使用[手工验收清单](docs/sdk-rollout.md)在目标环境记录员工身份、撤权、真实业务回执、任务恢复与容量；生产验收工具会把缺少配置的项目标为待验（[企业验收](docs/verification.md#中文指南)、[生产检查](docs/production.md)）。[既有验证记录](docs/validation/2026-12-16-enterprise.json)、[模型验证](docs/live-evaluation.md)与[负载实测](docs/production-checks.md)可结合记录中的源码版本与环境理解。

## 文档索引

- **入门与迁移**：[快速开始（中文）](docs/quickstart.zh-CN.md) · [安装与版本说明](docs/distribution.md#中文说明) · [迁移 0.12 → 1.0](docs/migration-0.12-to-1.0.md) · [Agent 指南（AGENTS.md 片段）](docs/agent-guide.zh-CN.md) · [Agent Skill](skills/dsh-app-sdk/SKILL.md)
- **API、错误与测试**：[Node.js 指南](docs/node-api.zh-CN.md) · [参考速查](docs/reference.zh-CN.md) · [Agent API](docs/agent-api.zh-CN.md) · [组合应用](docs/composed-app.md) · [错误处理 `DshError`](docs/errors.zh-CN.md) · [离线测试与 `dsh-app test`](docs/testing.zh-CN.md) · [llms.txt](llms.txt)
- **工作流与审批**：[工作流（`workflow({ durable })`）](docs/workflow.zh-CN.md) · [持久化流程](docs/durable.md#中文说明) · [依赖图](docs/dag.md#中文说明) · [工具级人工审批](docs/tool-approval.md) · [审批检查点](docs/checkpoint.zh-CN.md) · [审批收件箱](docs/inbox.md)
- **Studio 与员工工作台**：[Studio 包（安装/迁移）](docs/studio-package.zh-CN.md) · [Studio 中文指南](docs/studio.zh-CN.md) · [Docker 部署](docs/studio-deploy.zh-CN.md) · [发布与灰度](docs/publishing.zh-CN.md) · [企业开户/SSO/目录](docs/onboarding.zh-CN.md) · [企业验收](docs/verification.md#中文指南) · [生产检查](docs/production.md) · [工作空间定制](docs/workspace.zh-CN.md)
- **插件与扩展**：[能力层（web、通知与 DSH 插件接入）](docs/capabilities.zh-CN.md) · [plugin-kit 指南](docs/plugin-kit.zh-CN.md) · [插件兼容性报告](docs/plugin-compatibility.zh-CN.md) · [插件 API](docs/plugin-api.zh-CN.md) · [内置插件](docs/plugin-catalog.md) · [开发插件](docs/plugin-development.md#中文说明) · [社区插件](docs/community.zh-CN.md) · [DSH 原生运行时](docs/dsh.md#中文说明) · [MCP](docs/mcp.md#中文说明) · [Agent Skills](docs/skills.md#中文说明) · [统一扩展](docs/app-extensions.md)
- **知识、连接器与业务**：[Dify 与 RAGFlow](docs/rag.md#中文说明) · [导入资料](docs/documents.md#中文指南) · [PostgreSQL](docs/postgres.md) · [业务连接器](docs/connectors.md) · [连接器映射](docs/connector-mapping.md) · [办公智能体](docs/business.md) · [业务模板](docs/business-templates.md) · [补货流程](docs/replenishment.md) · [OpenAPI 工具](docs/openapi-tools.md)
- **企业接入与运维**：[网关与客户端](docs/gateway-api.md) · [HTTP 与流式响应](docs/http.md#中文说明) · [客户端兼容性](docs/client-compatibility.md#中文说明) · [模型网关](docs/model-gateway.zh-CN.md) · [模型中心](docs/model-center.zh-CN.md) · [可观测性](docs/observability.md#中文说明) · [配额](docs/quota.md#中文指南) · [审计](docs/audit.md#中文指南) · [预算](docs/budget.md#中文指南) · [企业指南](docs/enterprise-guide.zh-CN.md)
- **工程深潜（9 篇中英双语文章）**：[全部文章](https://yuhangwu97.github.io/dsh-app-sdk/articles/) · [零信任运行时](https://yuhangwu97.github.io/dsh-app-sdk/articles/zero-trust-runtime/) · [请求中撤权 TOCTOU](https://yuhangwu97.github.io/dsh-app-sdk/articles/toctou-revocation/) · [PostgreSQL RLS 与混合检索](https://yuhangwu97.github.io/dsh-app-sdk/articles/postgres-rls/) · [持久化审批与回执对账](https://yuhangwu97.github.io/dsh-app-sdk/articles/durable-receipts/) · [五层架构与零依赖 CI 守卫](https://yuhangwu97.github.io/dsh-app-sdk/articles/five-layer-architecture/) · [三语言与可观测性](https://yuhangwu97.github.io/dsh-app-sdk/articles/multi-language-observability/)
- **项目**：[英文长文 README](README.en.md) · [变更日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [代码规范](CODE_OF_CONDUCT.md) · [MIT 许可](LICENSE) · [官网](https://yuhangwu97.github.io/dsh-app-sdk/) · [示例索引](examples/README.md) · [问题反馈](https://github.com/yuhangwu97/dsh-app-sdk/issues)

[项目首页](README.md) · [English](README.en.md) · [安全策略](SECURITY.md) · [架构与 ADR](docs/architecture.md) · [客户端兼容性](docs/client-compatibility.md) · [安装与版本说明](docs/distribution.md#中文说明) · [变更日志](CHANGELOG.md)
