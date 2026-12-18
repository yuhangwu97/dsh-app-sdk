# Client compatibility · 客户端兼容性

[HTTP contract](http.md) · [Observability](observability.md) · [Source and releases](distribution.md) · [中文说明](#中文说明)

## Choose a runtime

This matrix covers the 3-language SDK parity target for [v0.1.0](distribution.md) (`@yuhangwu97/dsh-app-sdk@0.1.0` on npm and `clients/go/v0.1.0` for Go; Python remains available via GitHub Releases archives or source builds). **TypeScript, Go, and Python** all support both **in-process direct execution** and the shared **multi-tenant HTTP/SSE gateway**. Keep client and gateway revisions aligned in your deployment record. In gateway mode, the Node.js host always controls tenant grants, model credentials, evidence validation, and write access.

| Source | Minimum runtime | In-process & gateway operations | SSE progress streaming | Partial sync 409 receipts | Workflow orchestration | Health, metrics & `X-Request-Id` |
| --- | --- | --- | --- | --- | --- | --- |
| [Node.js / TypeScript SDK](node-api.md) | Node.js 24.9 | Direct in-process APIs + hosts all 6 gateway ops (`run`, `chat`, `team`, `search`, `ask`, `sync`) | HTTP handler emits SSE (`status`, `heartbeat`, `response`, `error`) | `reportPartial: true` returns `error.completed` | Local `dag()`, agents, and restart-safe `durableWorkflow()` with external store | Serves `/healthz`, `/readyz`, `/metrics`, OpenTelemetry, Prometheus, `X-Request-Id` |
| [Go SDK](../clients/go/README.md) | Go 1.22 | Direct in-process runner + all 6 gateway ops (`Run`, `Chat`, `Team`, `Search`, `Ask`, `Sync`) with `context.Context` | Optional callback streaming (`status`, `heartbeat`, post-200 `error`) | `SyncRequest.ReportPartial` + 409 `APIError.Completed` receipts (`AsSyncConflict`) | `Workflow` (`Step` with `When`/`Otherwise`, `Parallel` / `ParallelStep` with bounded concurrency & fail-fast cancellation) | `Healthz`, `Readyz`, `Metrics`, `WithRequestID(ctx, id)` |
| [Python SDK](../clients/python/README.md) | Python 3.10 | Direct in-process runner + sync `Client` & `asyncio` `AsyncDshClient` (zero external runtime deps), all 6 ops | Optional sync/async `on_event` / `on_status` SSE callback (`status`, `heartbeat`, post-200 `error`) | `report_partial=True` + `SyncConflictError(GatewayError)` with `completed` receipts | Sync `Workflow` & `AsyncWorkflow` (`step`, `branch`, `parallel` with bounded concurrency) | `healthz`, `readyz`, `metrics`, `request_id` header & error propagation |

- **In-process & gateway dual mode**: TypeScript, Go, and Python can run agents and tools directly in-process with zero external gateway deployment, or connect over HTTP/SSE to a shared multi-tenant Node.js gateway.
- **All six gateway operations**: `run`, `chat`, `team`, `search`, `ask`, and `sync`. Knowledge writes (`sync`) are disabled by default on the server and must be explicitly enabled and authorized before use.
- **SSE progress across all three languages**: TypeScript hosts the SSE stream, and Go and Python (both sync and `asyncio`) stream `status` and `heartbeat` events incrementally while checking the final `response` or post-200 `error` frame.
- **Conflict receipts (`reportPartial`) across all three languages**: Every client can opt into [conflict receipts](sync.md#conflict-receipts) (`reportPartial: true`) so an HTTP 409 `REVISION_CONFLICT` returns the list of operations that already succeeded (`completed`). Always reconcile partial receipts before resubmitting interrupted batches.
- **Operational probes & request tracing across all three languages**: Every client exposes `healthz`, `readyz`, and `metrics` (with optional Bearer token support for `/metrics`) plus `X-Request-Id` correlation matching [docs/observability.md](observability.md).
- **Local workflows vs. server-side durable approvals**: Go `Workflow` and Python `Workflow`/`AsyncWorkflow` execute `step`, `branch`, and bounded `parallel` graphs inside the caller process with cooperative cancellation. The six HTTP gateway routes do not expose restart-safe approval recovery directly; applications needing cross-process durable approvals should wrap the Node.js host's [durable workflow API](durable.md). Visual workflow exports for Go and Python start a local Node.js process, while ordinary HTTP clients only need network access to the gateway.
- **Versioning & distribution**: `@yuhangwu97/dsh-app-sdk@0.1.0` is live on [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.1.0) (`latest`) with GitHub Release [`v0.1.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0), and Go is tagged at `clients/go/v0.1.0`. Python (`0.1.0`) remains available via GitHub Releases archives or source builds (not yet published to PyPI).

## Verify a checkout

Use a clean checkout and the toolchains above, running from the repository root:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test test/client-versions.test.mjs test/openapi.test.mjs
npm run test:clients
cd clients/go && go test -race -v ./...
cd clients/python && python3 -m unittest discover -s tests -v
```

The Node tests check source metadata and HTTP examples. `npm run test:clients` runs the Go and Python suites and starts a loopback gateway for their support and publishing examples. These checks use synthetic records, scripted model responses, and real DSH tool execution with zero hosted inference requests.

## 中文说明

上表对应三语言（TypeScript / Go / Python）全量对等能力矩阵（基于 `0.1.0` 协议；Node.js 核心包 `@yuhangwu97/dsh-app-sdk@0.1.0` 已发布至 npm，Go 子模块已发布标签 `clients/go/v0.1.0`，Python 通过 GitHub Releases 离线归档或源码构建安装）。**TypeScript、Go 与 Python 均支持进程内直接执行与多租户 HTTP/SSE 网关双模式**；网关模式下由 Node.js 宿主统一把控租户权限、模型密钥、答案校验与写入开关：

- **双模式与六大接口**：三语言均支持进程内直调，并完整覆盖网关 `run`、`chat`、`team`、`search`、`ask`、`sync` 六大操作；Python 同时提供同步 `Client` 与基于标准库 `asyncio` 的零依赖 `AsyncDshClient`。
- **全语言 SSE 实时进度流**：Go 与 Python（同步/异步回调）均支持增量接收 `status` / `heartbeat` 进度事件，并在 HTTP 200 后正确识别并抛出流内 `error` 帧。
- **全语言并发工作流**：TypeScript 提供 `dag()` 与持久化审批流；Go（`Workflow`）与 Python（`Workflow` / `AsyncWorkflow`）均在调用方进程内支持顺序步骤（`step`）、条件分支（`branch`）与受控并发（`parallel`）及失败即取消语义。跨进程重启可恢复的人工审批仍由宿主侧 [持久化工作流](durable.md) 托管。
- **全语言 409 部分同步回执**：知识写入默认关闭；启用后，三语言客户端均支持开启 `reportPartial` 选项，在 HTTP 409 `REVISION_CONFLICT` 冲突时直接获取已成功写入的 `completed` 回执列表，避免盲目重试导致重复写入。
- **全语言运维探针与请求追踪**：三语言均内置 `/healthz`、`/readyz`、`/metrics`（支持可选 Bearer 令牌）与 `X-Request-Id` 关联头传递（详见 [可观测性文档](observability.md)）。
- **部署与验证说明**：可视化工作流导出的 Go / Python 快捷包会拉起本地 Node.js 进程，而普通 HTTP 客户端仅需网络连通网关。按文首命令可分别运行 Node 协议校验、Go（`go test -race`）与 Python（`unittest`）测试套件及端到端示例；测试均使用脚本模型，不触发外部付费推理，也未验证 PyPI 上架状态。
