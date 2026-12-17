# Python client

[中文说明](#中文说明) · [Gateway contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [Runnable example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/support.py)

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. A Python job can sync an employee handbook and check that answers cite the latest revision. For questions about deadlines, the host can expose your leave API as an authorized tool and load a [reviewed DSH clock plugin](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-catalog.md) to supply the current time.

Both the synchronous `Client` and asynchronous `AsyncDshClient` target Python 3.10+ with **zero external runtime dependencies** (standard library only). Define sync or async local workflows and call the Node.js gateway over HTTP with JSON responses, SSE progress, operational probes, and `X-Request-Id` correlation. The gateway runs DSH and manages model credentials, tools, memory and tenant access.

## Try the support demo

From the repository root, install the server dependencies with `npm ci --ignore-scripts --no-audit --no-fund` and start the gateway with `npm run serve`. In a second terminal at the repository root, use an active virtual environment.

```sh
python3 -m pip install ./clients/python
python3 clients/python/examples/support.py
```

The example checks a synthetic order, policy search, a cited answer and team delegation. It verifies two chat turns over SSE and checks that a fresh thread cannot recall the order. It reads `DSH_APP_URL` (default `http://127.0.0.1:8787`) and `DSH_APP_SESSION` (default `demo-session` on loopback only).

## Use in your application

Supply a gateway base URL without the `/v1` suffix and a raw session token without the `Bearer` prefix. The token comes from your application.

```python
import os
from dsh_app_sdk import Client, GatewayError

client = Client(os.environ["DSH_APP_URL"], os.environ["DSH_APP_SESSION"])
try:
    result = client.ask("returns", "How long do I have?", on_status=print, request_id="req-1")
except GatewayError as exc:
    print(exc.status, exc.code, exc.request_id)
else:
    print(result["answer"], result["citations"], client.last_request_id)
```

For `asyncio` services, use `AsyncDshClient` as an async context manager. Both sync and async SSE callbacks are accepted via `on_event` (or `on_status`), and cancelling an awaiting task immediately closes the socket.

```python
from dsh_app_sdk import AsyncDshClient

async with AsyncDshClient(url, session) as client:
    ok = await client.readyz()
    result = await client.run("Check order A41", on_event=on_progress, request_id="req-2")
    metrics_text = await client.metrics(token=metrics_token)
```

| Method | Return value |
| --- | --- |
| `run(input)` | `RunResult` with `text`, `receipts`, `executedTools`, `modelCalls` and `usage` |
| `chat(thread, input)` | `RunResult` for the specified conversation |
| `team(input)` | `RunResult` from the configured team |
| `search(query, limit=5)` | `list[Passage]` containing `id`, `revision` and `text`. Limit is 1 to 50. |
| `ask(query, question)` | `Answer` containing `answer` and `citations` with source IDs and revisions |
| `sync(changes, dry_run=False, report_partial=False)` | `SyncReport` with counts and one result per document |
| `healthz()` / `readyz()` | `bool` (`True` on 200 `ok`/`ready`, `False` on 503 `unhealthy`/`not_ready`) |
| `metrics(token=None)` | Prometheus exposition `str` from `GET /metrics` (optional Bearer token) |

The result types are `TypedDict` definitions with the gateway's original JSON field names. Both `usage` and its `cacheReadTokens` count can be `None` when unavailable.

Every gateway method accepts an optional `request_id` (sent as `X-Request-Id`). The server-returned `X-Request-Id` is captured on `client.last_request_id` (thread-local on `Client`, task-local on `AsyncDshClient`) and on `GatewayError.request_id` (`GatewayError` is an alias for `ClientError`).

Every POST method accepts an optional `on_status` / `on_event` callback to request SSE progress (`"processing"` or `"heartbeat"`). An SSE error may have HTTP status 200. Before a response arrives, `GatewayError.status` is `None`. A clean stream ending without a terminal event raises `INCOMPLETE_STREAM`. Check downstream state before resubmitting interrupted work.

Both clients use direct HTTPS connections, accept plain HTTP only on loopback, refuse redirects, and never retry requests. Set `timeout` in seconds (default 65) and `max_response_bytes` (default 4 MiB) on the constructor. Avoid logging session tokens or sensitive output.

Run offline tests from the repository root:

```sh
cd clients/python && python3 -m unittest discover -s tests -v
```

## Publish knowledge & parallel workflows

Start the demo gateway with `npm run serve -- --editing`. From the repository root, use the same virtual environment to run the [publishing example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/workflow.py).

```sh
DSH_APP_SESSION=demo-editor python3 clients/python/examples/workflow.py
```

```python
from dsh_app_sdk import KnowledgeChange, SyncConflictError

changes: list[KnowledgeChange] = [
    {"op": "upsert", "id": "travel", "markdown": "Submit expenses within 30 days."},
]
try:
    report = client.sync(changes, report_partial=True)
except SyncConflictError as exc:
    # Subclass of GatewayError / ClientError; exc.completed is a validated tuple of
    # committed prefix SyncResult dicts (or None on preflight conflict).
    print(exc.status, exc.code, exc.completed, exc.request_id)
```

Send 1–100 unique document IDs per batch. Save `report["results"][i]["revision"]` as `expectedRevision` for edits and removals. Use `report_partial=True` to receive 409 `REVISION_CONFLICT` as `SyncConflictError` with validated `completed: tuple[SyncResult, ...] | None` receipts for reconciliation before retrying.

`Workflow` accepts named `Step` instances and supports immutable chaining via `.step(...)`, `.branch(...)`, and `.parallel(tasks, concurrency=4)` (bounded `ThreadPoolExecutor` with cooperative `threading.Event` cancellation on first failure). For `asyncio` pipelines, use `AsyncWorkflow`:

```python
from dsh_app_sdk import AsyncWorkflow

flow = (
    AsyncWorkflow()
    .step(normalize_query)
    .branch(needs_docs, fetch_context)
    .parallel({"policy": search_policy, "orders": lookup_orders}, concurrency=4)
    .step(combine_results)
)
answer = await flow.run(initial)
```

`AsyncWorkflow.parallel(...)` bounds concurrency via `asyncio.Semaphore`, cancels sibling tasks and skips queued work on the first failure, waits for sibling cleanup, and raises `StepError` preserving the original `__cause__`.

## 中文说明

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Python 3.10 及以上版本可用，同步客户端 `Client` 与异步客户端 `AsyncDshClient` 均**零外部运行时依赖**（仅依赖标准库）。工作流支持本地同步/异步编排，通过 HTTP 调用 Node.js 网关，支持 JSON 响应、SSE 进度、健康检查/指标探针与 `X-Request-Id` 链路关联。

在仓库根目录运行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `npm run serve`，另开终端安装 `./clients/python` 并运行 `clients/python/examples/support.py`。默认连接 `http://127.0.0.1:8787` 与 `demo-session`（明文 HTTP 和公开演示令牌仅限回环地址）。客户端拒绝重定向，不自动重试。

- **同步与异步客户端**：`Client` 与 `async with AsyncDshClient(...) as client:` 均提供 `run`、`chat`、`team`、`search`、`ask`、`sync`、`healthz`、`readyz`、`metrics` 九个方法；`AsyncDshClient` 的 `on_event` / `on_status` 兼容同步与异步 SSE 回调，并在任务取消时立即关闭底层连接。
- **探针与请求关联**：`healthz()` / `readyz()` 在 200 返回 `True`、503 返回 `False`；`metrics(token=None)` 请求 `GET /metrics` 并支持可选 Bearer 令牌。所有方法支持 `request_id` 参数发送 `X-Request-Id`，服务端回传值记录在 `client.last_request_id` 与 `GatewayError.request_id`（`GatewayError` 为 `ClientError` 别名）。
- **知识同步部分回执**：`sync(..., report_partial=True)` 在版本冲突时抛出 `SyncConflictError`（`GatewayError` / `ClientError` 子类），通过 `completed`（`tuple[SyncResult, ...] | None`）暴露已提交前缀回执，便于对账后重试。
- **并行工作流**：`Workflow` 支持 `.step(...)`、`.branch(...)` 及 `.parallel(tasks, concurrency=4)`（基于有界 `ThreadPoolExecutor` 与协作取消事件）；`AsyncWorkflow` 提供完整的异步 `.step` / `.branch` / `.parallel`（基于 `asyncio.Semaphore` 与任务组级联取消），遇错时停止后续任务、等待清理并以 `StepError` 保留原始 `__cause__`。
