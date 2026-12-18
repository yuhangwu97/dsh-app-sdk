# Client compatibility · 客户端兼容性

[HTTP contract](http.md) · [Observability](observability.md) · [Source and releases](distribution.md) · [中文说明](#中文说明)

## Choose a runtime

This table describes **main**. The [v0.1.0 release](distribution.md) includes the original gateway clients. Go/Python in-process APIs and the single-question helpers require current source. The [application facade and browser transport](app.md) are also unreleased.

| Source | Minimum runtime | In-process runtime (zero ext. deps) | HTTP gateway operations & SSE | Partial sync 409 receipts | Workflow & durable approvals | Health, metrics & `X-Request-Id` |
| --- | --- | --- | --- | --- | --- | --- |
| [Node.js / TypeScript SDK](node-api.md) | Node.js 24.9 | `tool`, `createAgent`, `textKnowledge` / `markdownKnowledge` / `askKnowledge`, `durableWorkflow`, loopback DSH bridge | Hosts all 6 gateway ops (`run`, `chat`, `team`, `search`, `ask`, `sync`) + SSE (`status`, `heartbeat`, `response`, `error`) | `reportPartial: true` returns `error.completed` | Local `dag()`, agents, and restart-safe `durableWorkflow()` with external store | Serves `/healthz`, `/readyz`, `/metrics`, OpenTelemetry, Prometheus, `X-Request-Id` |
| [Go SDK](../clients/go/README.md) | Go 1.22 | Pure stdlib: `NewTool`, `NewAgent` (`DeepSeekModel` / `OpenAIModel` / `ScriptedModel`), `TextKnowledge` / `MarkdownKnowledge` / `AskKnowledge`, `NewDurableWorkflow`, `StartDSHBridge` / `RunWithDSHBridge` | All 6 gateway ops (`Run`, `Chat`, `Team`, `Search`, `Ask`, `Sync`) + optional SSE callback (`status`, `heartbeat`, post-200 `error`) | `SyncRequest.ReportPartial` + 409 `APIError.Completed` receipts (`AsSyncConflict`) | Stateless `Workflow` / `Parallel` / `ParallelStep` + in-process `NewDurableWorkflow` (`CheckpointStore`, CAS, `ReconcileOnError`, `ReadReceipt`) | `Healthz`, `Readyz`, `Metrics`, `WithRequestID(ctx, id)` |
| [Python SDK](../clients/python/README.md) | Python 3.10 | Pure stdlib (sync & `asyncio`): `tool`, `create_agent` (`DeepSeekModel` / `OpenAIModel` / `ScriptedModel`), `text_knowledge` / `markdown_knowledge` / `ask_knowledge` / `aask_knowledge`, `durable_workflow`, `DSHBridgeServer` | Sync `Client` & `asyncio` `AsyncDshClient`, all 6 ops + sync/async `on_event` / `on_status` SSE callback | `report_partial=True` + `SyncConflictError(GatewayError)` with `completed` receipts | Sync `Workflow` & `AsyncWorkflow` (`step`, `branch`, `parallel`) + in-process `durable_workflow` (sync & `a*` async, CAS, `reconcile_on_error`, `read_receipt`) | `healthz`, `readyz`, `metrics`, `request_id` header & error propagation |

- **In-process Mode (zero Node.js)**: TypeScript, Go (1.22+ pure stdlib), and Python (3.10+ pure stdlib, sync + `asyncio`) all run host-authorized business tools, native tool-calling agents, tenant/ACL knowledge with TOCTOU citation reloads, and CAS durable approval workflows directly inside the host process—plus an optional ephemeral loopback DSH subprocess bridge (`StartDSHBridge` in Go; `DSHBridgeServer` in Python) when integrating local DSH plugins under the same zero-credential child boundary.
- **HTTP Gateway Mode (all six operations)**: `run`, `chat`, `team`, `search`, `ask`, and `sync`. Centralize model credentials, DB pools, and tenant grants inside one Node.js gateway when multiple polyglot services share one policy boundary. Knowledge writes (`sync`) are disabled by default on the server and must be explicitly enabled and authorized before use.
- **SSE progress across all three languages**: TypeScript hosts the SSE stream, and Go and Python (both sync and `asyncio`) stream `status` and `heartbeat` events incrementally while checking the final `response` or post-200 `error` frame.
- **Conflict receipts (`reportPartial`) across all three languages**: Every client can opt into [conflict receipts](sync.md#conflict-receipts) (`reportPartial: true`) so an HTTP 409 `REVISION_CONFLICT` returns the list of operations that already succeeded (`completed`). Always reconcile partial receipts before resubmitting interrupted batches.
- **Operational probes & request tracing across all three languages**: Every client exposes `healthz`, `readyz`, and `metrics` (with optional Bearer token support for `/metrics`) plus `X-Request-Id` correlation matching [docs/observability.md](observability.md).
- **In-process durable approvals vs. shared gateway approvals**: In in-process mode, TypeScript (`durableWorkflow`), Go (`NewDurableWorkflow`), and Python (`durable_workflow`) all provide CAS checkpoints, SHA-256 plan digests, deterministic idempotency keys, historical approval rechecks, and `reconcileOnError` / `readReceipt` reconciliation. In shared gateway mode, the six HTTP routes do not expose restart-safe approval recovery directly; cross-service durable approvals remain on the Node.js host's [durable workflow API](durable.md) while Go/Python clients use stateless `Workflow` / `Parallel` graphs. Visual workflow exports for Go and Python start a local Node.js process, while ordinary HTTP clients only need network access to the gateway.
- **Versioning & distribution**: `@yuhangwu97/dsh-app-sdk@0.1.0` is live on [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.1.0) (`latest`) with GitHub Release [`v0.1.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0), and Go is tagged at `clients/go/v0.1.0`. Python (`0.1.0`) remains available via GitHub Releases archives or source builds (not yet published to PyPI).

## Verify a checkout

Use a clean checkout and the toolchains above, running from the repository root:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test test/client-versions.test.mjs test/openapi.test.mjs
npm run test:clients
cd clients/go && go test -race -v ./... && go run ./examples/inprocess
cd clients/python && python3 -m unittest discover -s tests -v && PYTHONPATH=. python3 examples/inprocess.py
```

The Node tests check source metadata and HTTP examples. `npm run test:clients` runs the Go and Python suites and starts a loopback gateway for their support and publishing examples. These checks use synthetic records, scripted model responses, and real DSH tool execution with zero hosted inference requests.

## 中文说明

上表对应主干。v0.1.0 提供原有网关客户端。Go/Python 进程内能力、单问题快捷方法和[三个新子路径](app.md)需要从主干构建。

- **进程内原生模式（零 Node.js、纯标准库）**：Go（`NewTool` / `NewAgent` / `AskKnowledge` / `NewDurableWorkflow` / `StartDSHBridge`）与 Python（`tool` / `create_agent` / `ask_knowledge` / `durable_workflow` / `DSHBridgeServer`，完整同步与 `asyncio` 支持）均无外部运行时依赖，可直接在业务进程内运行受权工具、知识检索引用复核、CAS 持久化审批流及可选本机回环 DSH 桥接。
- **HTTP 网关模式与六大接口**：三语言均完整覆盖网关 `run`、`chat`、`team`、`search`、`ask`、`sync` 六大操作；Python 同时提供同步 `Client` 与基于标准库 `asyncio` 的零依赖 `AsyncDshClient`。
- **全语言 SSE 实时进度流**：Go 与 Python（同步/异步回调）均支持增量接收 `status` / `heartbeat` 进度事件，并在 HTTP 200 后正确识别并抛出流内 `error` 帧。
- **全语言并发与持久化工作流**：进程内模式下三语言均原生提供 CAS 检查点、SHA-256 计划摘要、历史审批复核与 `reconcileOnError` 回执对账；共享网关模式下，Go（`Workflow` / `Parallel`）与 Python（`Workflow` / `AsyncWorkflow`）在调用方进程执行无状态步骤与受控并发，跨服务共享审批流仍由宿主侧 [持久化工作流](durable.md) 托管。
- **全语言 409 部分同步回执**：知识写入默认关闭；启用后，三语言客户端均支持开启 `reportPartial` 选项，在 HTTP 409 `REVISION_CONFLICT` 冲突时直接获取已成功写入的 `completed` 回执列表，避免盲目重试导致重复写入。
- **全语言运维探针与请求追踪**：三语言均内置 `/healthz`、`/readyz`、`/metrics`（支持可选 Bearer 令牌）与 `X-Request-Id` 关联头传递（详见 [可观测性文档](observability.md)）。
- **部署与验证说明**：可视化工作流导出的 Go / Python 快捷包会拉起本地 Node.js 进程，而普通 HTTP 客户端仅需网络连通网关。按文首命令可分别运行 Node 协议校验、Go（`go test -race`）与 Python（`unittest`）测试套件及端到端示例；测试均使用脚本模型，不触发外部付费推理，也未验证 PyPI 上架状态。
