多数企业的业务后端并不是纯 Node.js：核心交易与订单服务往往跑在 Go 上，数据管道与内部平台写在 Python 里，更多内部系统通过 OpenAPI 网关集成。如果把上游模型 API Key、知识库凭据和权限判断分别复制到每种语言的服务里，只要一个服务少做一次鉴权或漏了一处撤权复核，就会形成横向越权面。

`dsh-app-sdk` 为多语言后端提供两条对称的接入路径：

1. **进程内原生模式（零 Node.js 依赖）：** Go（1.22+）与 Python（3.10+）均已提供零外部依赖的标准库进程内运行时——直接在业务进程内运行宿主授权业务工具、工具调用 Agent、租户/ACL 知识库与引用复核、持久化审批与回执对账工作流，以及可选的本机回环 DSH 子进程桥接（Go `StartDSHBridge` / `RunWithDSHBridge`，Python `DSHBridgeServer`），适合独立微服务或无需额外部署网关的场景。
2. **统一租户网关模式（HTTP + SSE + OpenAPI 3.1）：** 当多语言团队希望把模型密钥、数据库连接池和持续鉴权收口在单点时，由一套 Node.js 租户网关集中持有敏感凭据，Go 与 Python 客户端只携带业务会话令牌，在流式进度、冲突回执、并发编排、请求关联与运维探针上保持协议级对等。详细兼容矩阵与运维配置见[客户端兼容性](../../docs/client-compatibility.md)与[可观测性文档](../../docs/observability.md)。

## 一条极窄的网关契约：非 Node 服务永不触碰模型密钥

[`src/gateway/http.ts`](../../src/gateway/http.ts) 只开放 6 条精确的 `POST` 业务路由（完整契约定义在 [OpenAPI 3.1](../../docs/openapi.json) 与 [HTTP 接入指南](../../docs/http.md) 中）：

- `/v1/run`、`/v1/chat`、`/v1/team`：执行单 Agent、带服务端记忆线程的多轮对话，以及受控委派的多 Agent 团队。
- `/v1/search`、`/v1/ask`：按当前会话可见范围检索段落，或返回经服务端重载复核的带引用回答。
- `/v1/sync`：默认关闭的增量知识写入入口，显式启用并授权后方可用。

网关在入口处做四道硬收敛：拒绝带查询字符串的路径、要求唯一的 `Authorization: Bearer <session>` 与未压缩的 UTF-8 `application/json`（默认上限 `65_536` 字节）、忽略客户端伪造的 `X-User` 等身份提示、并用 Zod 对输出做白名单投影（主动剥离执行轨迹、委派明细和记忆快照）。任何异常只映射为固定错误码表中的安全码，绝不透传后端堆栈。

| 能力维度 | TypeScript 宿主 | [Go SDK](../../clients/go/README.md) | [Python SDK](../../clients/python/README.md) | [OpenAPI 3.1](../../docs/openapi.json) |
| --- | --- | --- | --- | --- |
| 进程内原生运行时（零外部依赖） | `tool` / `createAgent` / `askKnowledge` / `workflow`（持久化模式） | `NewTool` / `NewAgent` / `AskKnowledge` / `NewDurableWorkflow` / `StartDSHBridge` | `tool` / `create_agent` / `ask_knowledge` / `durable_workflow` / `DSHBridgeServer` | 不适用（仅网关契约） |
| 6 条网关路由 | 宿主托管与直调 | `Run`/`Chat`/`Team`/`Search`/`Ask`/`Sync` | 同步 `Client` + 零依赖 `AsyncDshClient` | 6 条 `POST` 完整 Schema |
| SSE 进度与流内错误 | `status`/`heartbeat`/`response`/`error` | `ProgressFunc` + `readEvents` | 同步/异步 `on_event` 回调 | 明确定义流内终态帧语义 |
| 409 部分同步回执 | `reportPartial: true` + `SyncConflictError` | `ReportPartial: true` + `AsSyncConflict` | `report_partial=True` + `SyncConflictError` | `SyncConflict` 响应模型 |
| 并发与持久化工作流 | [`workflow({ durable })`](../../docs/workflow.md) + `dag()`（低层 [`durableWorkflow`](../../docs/durable.md)） | `Workflow` + `Parallel` + `NewDurableWorkflow` | `Workflow` / `AsyncWorkflow.parallel` + `durable_workflow` | 业务侧自行编排 |
| 探针与请求关联 | `/healthz` `/readyz` `/metrics` + `X-Request-Id` | `Healthz`/`Readyz`/`Metrics` + `WithRequestID` | `healthz`/`readyz`/`metrics` + `request_id` | 标准头与错误码映射 |

在进程内模式下，Go（[`clients/go/durable.go`](../../clients/go/durable.go)）与 Python（[`clients/python/dsh_app_sdk/durable.py`](../../clients/python/dsh_app_sdk/durable.py)）均原生支持带 CAS 检查点、SHA-256 计划摘要、历史审批复核与 `reconcileOnError` 回执对账的持久化工作流；接入共享 HTTP 网关时，跨服务共享的 PostgreSQL 检查点与模型凭据则集中在网关宿主侧，调用方通过轻量 `Workflow` / `Parallel` 编排无状态步骤。

## 两个跨语言最容易踩坑的协议细节

要把多语言客户端真正做到行为一致，难点不在发 JSON，而在两类失败语义。

### 1. HTTP 200 之后的 SSE `error` 帧

只要客户端在 6 条路由上携带 `Accept: text/event-stream`，`createHttpHandler` 在通过传输校验后会立刻发回 `HTTP 200` 和 `event: status`（`{"status":"processing"}`），并按 `heartbeatMs`（默认 15 秒）发送 `event: heartbeat`。此时鉴权、配额或模型调用尚未结束。若中途被拒或超时，网关无法再改写 HTTP 状态码，只能发出终态 `event: error` 帧并关闭流：

```text
event: status
data: {"status":"processing"}

event: error
data: {"error":{"code":"REVISION_CONFLICT","completed":[{"id":"old","status":"removed"}]}}
```

因此 Go（[`clients/go/events.go`](../../clients/go/events.go)）与 Python（[`clients/python/dsh_app_sdk/async_client.py`](../../clients/python/dsh_app_sdk/async_client.py)）都把 `HTTP 200` 仅视为流已建立：只向回调透传经过校验的 `"processing"` / `"heartbeat"`，遇到 `error` 帧则构造带状态码 `200`、错误码和 `request_id` 的异常；如果在收到终态 `response` 或 `error` 前连接断开，统一返回 `INCOMPLETE_STREAM`，提醒调用方写入结果未知、先对账再重试。

### 2. `/v1/sync` 的 409 `reportPartial` 前缀回执

单次知识同步批次最多包含 100 条变更，写入按文档逐条原子提交。开启 `reportPartial: true` 后（见[冲突回执契约](../../docs/sync.md#中文指南)），网关会区分两类 `REVISION_CONFLICT`：

- **预检冲突：** 响应里省略 `completed`，代表零条写入生效。
- **写入竞态冲突：** 响应返回 `completed` 数组，按输入顺序严格记录已提交的前缀；发生冲突的正是 `changes[completed.length]`。

无论是服务端 [`src/gateway/http.ts`](../../src/gateway/http.ts)，还是 Go 的 [`clients/go/sync.go`](../../clients/go/sync.go) 与 Python 的 [`clients/python/dsh_app_sdk/_protocol.py`](../../clients/python/dsh_app_sdk/_protocol.py)，都会对 `completed` 做强校验——长度必须小于原批次、ID 和操作类型必须逐位对齐，任何畸形回执都会被降级为 `INVALID_RESPONSE`，避免客户端基于损坏的前缀继续写入。

下面是在 Go 中组合 `X-Request-Id`、`reportPartial` 冲突恢复与受控并发 `Parallel`（[`clients/go/parallel.go`](../../clients/go/parallel.go)）的真实调用方式：

```go
ctx := dshapp.WithRequestID(r.Context(), "req-sync-42")
report, err := client.Sync(ctx, dshapp.SyncRequest{
	Changes:       batch,
	ReportPartial: true,
}, func(status string) { log.Printf("sse=%s", status) })

if conflict, ok := dshapp.AsSyncConflict(err); ok {
	// conflict.Completed == nil 表示预检拦截；非 nil 时按前缀对账 batch[len(conflict.Completed)]
	reconcileFrom(conflict.Completed, conflict.RequestID)
}

results, err := dshapp.Parallel(ctx, "order-A41", 2,
	dshapp.Task[string, any]{Name: "policy", Run: func(c context.Context, _ string) (any, error) {
		return client.Search(c, "returns", 3)
	}},
	dshapp.Task[string, any]{Name: "agent", Run: func(c context.Context, id string) (any, error) {
		return client.Run(c, "Check "+id)
	}},
)
```

Python 侧的 `AsyncDshClient` 与 `AsyncWorkflow`（[`clients/python/dsh_app_sdk/workflow.py`](../../clients/python/dsh_app_sdk/workflow.py)）完全基于标准库 `asyncio` 实现、零第三方运行时依赖，语义与 Go 完全对齐：

```python
from dsh_app_sdk import AsyncDshClient, AsyncWorkflow, SyncConflictError

async with AsyncDshClient("https://gateway.internal", session) as client:
    try:
        await client.sync(
            changes,
            report_partial=True,
            on_event=lambda ev: print("sse:", ev),
            request_id="req-sync-42",
        )
    except SyncConflictError as err:
        # err.completed 为 None（预检）或已提交前缀 tuple[SyncResult, ...]
        reconcile(err.completed, request_id=err.request_id)

    flow = AsyncWorkflow().parallel(
        {
            "policy": lambda q: client.search(q, limit=3),
            "answer": lambda q: client.ask(q, "How long for returns?"),
        },
        concurrency=2,
    )
    bundle = await flow.run("returns")
```

## 端到端 `X-Request-Id` 与默认关闭的运维探针

在 [`src/gateway/http.ts`](../../src/gateway/http.ts) 中，每个 HTTP 响应（包括普通 JSON、错误响应、SSE 流和探针）都会写入 `X-Request-Id`：入站头满足 `^[a-zA-Z0-9._:/-]{1,128}$` 则原样回显，否则自动签发 UUIDv4。Go 通过 `WithRequestID` / `WithResponseRequestID` / `APIError.RequestID` 透传，Python 通过 `request_id` 参数、`contextvars` 隔离的 `last_request_id` 与 `ClientError.request_id` 透传，避免并发协程间串号。

运维端点默认关闭以兼容既有路由，按需开启后提供三类标准接口：

- `GET /healthz` 与 `GET /readyz`：探针回调通过 `runHealthProbe` 与严格超时（`healthChecks.timeoutMs`，默认 5000 ms）竞速，吞掉晚到拒绝与异常堆栈，统一返回 `200 {"status":"ok"|"ready"}` 或 `503 {"status":"unhealthy"|"not_ready"}`。
- `GET /metrics`：输出 Prometheus 0.0.4 文本格式；配置 `metricsToken` 后，强制校验 `Authorization: Bearer <token>`，对令牌做 SHA-256 摘要后调用 `crypto.timingSafeEqual` 常量时间比对（缺失返回 `401`，不匹配返回 `403`）。

## 无 PII、零依赖的 OpenTelemetry 与 Prometheus

很多企业服务端不愿为接一套 SDK 引入几十个 `@opentelemetry/*` 传递依赖或全局 monkey-patch。[`src/governance/otel.ts`](../../src/governance/otel.ts) 直接用 Node.js 内置能力实现了两套零外部依赖适配器：

1. **`createOtelTraceSink(options)`：** 实现标准 `TraceSink` 接口，将 `RunTrace` 及其嵌套 `operations` 转换为标准 OTLP/JSON v1 `ExportTraceServiceRequest`。它只采集白名单元数据——`dsh.role`、`dsh.status`、`gen_ai.usage.input_tokens`、`gen_ai.usage.output_tokens`、`gen_ai.usage.cache_read_input_tokens`、可选的 `dsh.usage.estimated_cost`，以及经安全正则校验的 `dsh.op.model` / `dsh.op.tool.<name>` 子 Span（通过 `deriveChildSpanId` 确定性派生父子关系）——**绝不读取或外发提示词、工具入参或用户标识**。传输层强制要求 `https://` 或回环 HTTP、禁止重定向（`redirect: 'error'`）、用有界队列 `maxQueueSize`（默认 1000）+ `dropped` 计数器防 OOM，并把导出异常隔离在 `onError` 中，确保遥测故障永不影响主链路。
2. **`createPrometheusCollector(options)`：** 在内存中维护四组低基数指标（`dsh_gateway_requests_total`、`dsh_gateway_request_duration_ms`、`dsh_agent_tokens_total`、`dsh_agent_model_calls_total`），标签严格收敛在 `operation`、`status`、`role`、`type` 等有限枚举，天然杜绝租户 ID / 用户 ID 导致的时序基数爆炸。

把两者接入网关只需二十余行代码：

```ts
const metrics = createPrometheusCollector({ defaultLabels: { service: 'support-gateway' } })
const otelSink = createOtelTraceSink({
  serviceName: 'support-gateway',
  environment: 'production',
  endpoint: 'https://otel-collector.internal:4318/v1/traces',
  headers: { Authorization: `Bearer ${process.env.OTLP_TOKEN}` },
})

const gateway = createTenantGateway<string>({
  authenticate,
  tenants: [{
    tenant: 'demo',
    onAudit: (event) => metrics.recordGatewayEvent(event),
    agent: { model, onTrace: (trace) => { metrics.recordTrace(trace); otelSink(trace) } },
  }],
})

const handler = createHttpHandler(gateway, {
  healthChecks: { live: () => true, ready: () => checkDbReady(), timeoutMs: 3_000 },
  metrics: () => metrics.render(),
  metricsToken: process.env.METRICS_TOKEN,
})
// 进程退出前调用 await otelSink.shutdown() 刷空有界缓冲队列
```

## 诚实的工程权衡与本地复验

每一项安全与零依赖约束都伴随明确取舍：

- **SSE 传进度，不传逐字草稿：** 在 `/v1/ask` 场景下，答案必须经过 `reload` 引用重载与 `validateAnswer` 业务规则复核后才能放行，流式吐出未经校验的 token 反而会破坏证据边界；SSE 的核心价值是长请求保活与防代理超时。
- **OTLP/JSON 而非 gRPC Protobuf：** 零依赖 OTLP 适配器直接对接标准 OTLP HTTP 端口（`4318/v1/traces`），不会自动插桩数据库或第三方 HTTP 客户端；若宿主已有完整 OpenTelemetry Collector 生态，也可通过 `export(payload)` 回调桥接。
- **Python 异步客户端不内置连接池与 HTTP/2：** 为坚持零外部依赖，`AsyncDshClient` 直接在标准库 `asyncio` 流上实现有界 HTTP/1.1 分块解析，单请求独立连接，换取极低供应链风险与可控内存上限。

在仓库根目录无需模型密钥即可完整复验观测端点、OpenAPI 契约与 Go / Python 双客户端套件（覆盖 [`test/ops-observability.test.mjs`](../../test/ops-observability.test.mjs)）：

```sh
npm run build
node --test test/ops-observability.test.mjs test/openapi.test.mjs
npm run test:clients
cd clients/go && go test -race -v ./...
cd clients/python && python3 -m unittest discover -s tests -v
```
