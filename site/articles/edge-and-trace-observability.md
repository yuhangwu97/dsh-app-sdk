Enterprise Agent 从实验走到线上，常常会在部署形态和事后排障两件事上同时撞墙：一边需要把网关塞进 Cloudflare Workers、Vercel Edge 或 Deno Deploy 这类没有完整 Node 内置模块的边缘环境；另一边当某个复杂运行变慢、状态异常或账单超支时，工程师却只剩下一堆脱敏后看不出因果、或者满是原始 PII 的日志。

`dsh-app-sdk` 用两个零额外运维依赖的模块分别给出答案：Web Fetch 边缘适配器 [`src/gateway/edge.ts`](../../src/gateway/edge.ts) 与离线 Trace 回放/比对/成本归因引擎 [`src/runtime/observability.ts`](../../src/runtime/observability.ts)。

## 1. 零 Node 内置模块的边缘网关：`createEdgeHandler`

完整 Node HTTP 服务器会用到 `node:http`、`node:fs` 或 `node:crypto` 等运行时能力，直接打包到轻量 Edge Isolate 往往无法通过构建检查。`src/gateway/edge.ts` 刻意克制为**零 `node:*` 导入**，仅依赖标准 Web Fetch 全局对象（`Request`、`Response`、`ReadableStream`、`TextEncoder`、`AbortController`、`URL` 与定时器）。

`createEdgeHandler(options)` 暴露一套完全对齐核心契约的无状态子集：

- **统一路由子集**：仅开放 `POST /v1/app`、`/v1/ask`、`/v1/chat`、`/v1/run` 四条高频业务端点（支持 `application/json` 严格校验、CORS 与 `OPTIONS` 预检返回 `204`）。
- **多平台同义导出**：除 `createEdgeHandler` 外，同时导出 `createFetchHandler`、`createServerlessHandler`、`createVercelEdgeHandler`、`createCloudflareWorker`、`createDenoHandler` 与 `createBunHandler`，底层共用同一套请求验证与 SSE/JSON 分支逻辑。
- **失败关闭与中断竞速**：路由解析和参数校验一定发生在打开 SSE 流之前（避免把 `400` 校验错误吞进 `200 text/event-stream`）；请求处理全程与 `AbortController` 超时和 `request.signal` 竞速，未配置运行时核心处理器时 `/v1/app` 直接以 `NOT_CONFIGURED` 拒绝。

## 2. 不重跑模型的时间旅行：`traceAt` 与 `replayTimeline`

排障时，很多人一说「Replay」就意味着重新调用一次 LLM——不仅花钱，而且非确定性采样往往复现不出当时的并发交错。

[`src/runtime/observability.ts`](../../src/runtime/observability.ts) 把 Replay 严格定义成**对已记录 Trace 的离线纯函数重构**，零网络、零磁盘、零重复推理：

- **`traceAt(trace, atMs)`**：重建 Trace 在任意毫秒 `atMs` 时刻的精确状态——有哪些 span/operation 正在 `running`、已经 `completed`/`failed`/`cancelled`，当前活跃操作及其索引是什么。
- **`createReplayTrace(trace).timeline({ stepMs })` / `replayTimeline(trace, options)`**：自动在每个操作开始、结束及固定步长处采样，生成确定的时间线状态序列，用来定位「究竟是第几毫秒哪两个工具发生重叠或空转等待（gaps / overlaps）」。
- **内置规模边界**：强制限制 `MAX_TRACES = 1000`、`MAX_OPERATIONS_PER_TRACE = 20_000` 与全局 `MAX_TOTAL_OPERATIONS = 50_000`，默认视口截断 `DEFAULT_MAX_OPERATIONS = 500`、最慢 Top-5 聚合，防止超大 Trace 拖垮管理台进程。

## 3. 架构级安全：默认不渲染原始输入输出 + 结构化 Diff

无论是 [`createTraceViewer`](../../src/runtime/observability.ts)（别名 `viewTrace`）、[`renderTraceTimeline`](../../src/runtime/observability.ts)（支持 JSON 与 Markdown），还是 [`traceToOtelSpans`](../../src/runtime/observability.ts)，安全边界都写死在规范化层：

- 只提取 `index`、`kind`、`tool`/`name`、`offsetMs`、`durationMs`、`status`、`role`、`specialist`、`model`、`traceId`、`spanId`、`parentSpanId` 等结构元数据；**原始请求参数、模型输入输出内容和凭证字段默认不进入视图与 OTel Span**。
- 当版本升级导致延迟劣化或失败率上升时，[`compareTraces(baseline, current, options)`](../../src/runtime/observability.ts)（别名 `diffTraces`）会把两次运行按 span 键对齐，输出每个操作的 `added / removed / changed / unchanged` 状态、`durationDeltaMs`、`offsetDeltaMs`、`tokensDelta`、`errorsDelta` 以及明确的 `regression` / `improvement` 标记与原因列表。

## 4. `attributeCost`：缺失定价宁可返回 `null`，绝不编造 `$0`

企业级 AI 应用上线后，财务与团队归因最怕两件事：一是把没配单价的新模型悄悄算成 `$0`，让账单虚低；二是只看总费用，分不清成本究竟消耗在哪个 `tenant`、`user`、`model`、`tool`、`step`、`run` 还是 `specialist` 上。

[`attributeCost`](../../src/runtime/observability.ts) 与多维聚合函数 [`rollupCosts`](../../src/runtime/observability.ts)、报表渲染 [`formatCostReport`](../../src/runtime/observability.ts) 遵循 **Fail-Closed Cost Attribution** 原则：

1. 所有单价均由宿主显式传入 `pricing`，SDK 绝不硬编码过期价格表。
2. 只要命中记录缺少模型单价、缺少 token 用量或工具未报告成本，该条目和总计直接返回 `cost: null`、`available: false` 并列入 `unpriced`，**绝不伪造成 `0`**；同时把已知部分的小计坦诚放在 `knownTotal` 中供人工审计。
3. 支持按 `tenant`、`user`、`model`、`tool`、`step`、`run`、`trace`、`role`、`specialist` 九个维度拆分或组合聚合。

相关源码与文档：
- [Edge Fetch 网关源码 `src/gateway/edge.ts`](../../src/gateway/edge.ts)
- [Trace 查看、时间旅行、Diff 与成本归因 `src/runtime/observability.ts`](../../src/runtime/observability.ts)
- [Edge Serverless 指南 `docs/edge-serverless.md`](../../docs/edge-serverless.md)
- [Trace 可观测性指南 `docs/trace-observability.md`](../../docs/trace-observability.md)
- [Edge 与可观测测试 `test/edge-serverless.test.mjs`](../../test/edge-serverless.test.mjs) / [`test/observability.test.mjs`](../../test/observability.test.mjs)
