# Python client

[中文说明](#中文说明) · [Gateway contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [Runnable example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/support.py)

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. A Python job can sync an employee handbook and check that answers cite the latest revision. For questions about deadlines, the host can expose your leave API as an authorized tool and load a [reviewed DSH clock plugin](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-catalog.md) to supply the current time.

The synchronous Python 3.10+ client uses only the standard library. Define workflows locally and call the Node.js gateway over HTTP with JSON responses or SSE progress. The gateway runs DSH and manages model credentials, tools, memory and tenant access.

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
from dsh_app_sdk import Client, ClientError

client = Client(os.environ["DSH_APP_URL"], os.environ["DSH_APP_SESSION"])
try:
    result = client.ask("returns", "How long do I have?", on_status=print)
except ClientError as exc:
    print(exc.status, exc.code)
else:
    print(result["answer"], result["citations"])
```

| Method | Return value |
| --- | --- |
| `client.run(input)` | `RunResult` with `text`, `receipts`, `executedTools`, `modelCalls` and `usage` |
| `client.chat(thread, input)` | `RunResult` for the specified conversation |
| `client.team(input)` | `RunResult` from the configured team |
| `client.search(query, limit=5)` | `list[Passage]` containing `id`, `revision` and `text`. Limit is 1 to 50. |
| `client.ask(query, question)` | `Answer` containing `answer` and `citations` with source IDs and revisions |
| `client.sync(changes, dry_run=False)` | `SyncReport` with counts and one result per document |

The result types are `TypedDict` definitions with the gateway's original JSON field names. Both `usage` and its `cacheReadTokens` count can be `None` when unavailable.

Every method accepts an optional `on_status` callback. Passing it requests SSE. The callback runs synchronously and receives `"processing"` or `"heartbeat"`. Keep it short. The method returns the checked final result. An SSE error may have HTTP status 200. Before a response arrives, `ClientError.status` is `None`. A clean stream ending without a terminal event raises `INCOMPLETE_STREAM`. Check downstream state before resubmitting interrupted work.

The client uses direct HTTPS connections and accepts plain HTTP on loopback. It refuses redirects and never retries requests. Set `timeout` in seconds (default 65) and `max_response_bytes` (default 4 MiB) on the constructor. The socket timeout bounds blocking I/O. The client also checks elapsed time between SSE lines and before returning. The size limit covers the entire response including heartbeats. Avoid logging session tokens or sensitive output.

Run offline tests from the repository root.

```sh
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=clients/python python3 -m unittest discover -s clients/python/tests -v
```

## Publish knowledge from a local workflow

Start the demo gateway with `npm run serve -- --editing`. From the repository root, use the same virtual environment to run the [publishing example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/workflow.py).

```sh
DSH_APP_SESSION=demo-editor python3 clients/python/examples/workflow.py
```

The example previews a synthetic note, publishes it via SSE, checks the indexed revision and repeats the workflow to verify that the write is skipped. It then removes the note by revision. Both public demo sessions are restricted to loopback.

```python
from dsh_app_sdk import KnowledgeChange

changes: list[KnowledgeChange] = [
    {"op": "upsert", "id": "travel", "markdown": "Submit expenses within 30 days."},
]
preview = client.sync(changes, dry_run=True)
print(preview["created"], preview["unchanged"])
```

Send 1–100 unique document IDs per batch. Call `client.sync(changes)` to apply changes. Save the returned `report["results"][i]["revision"]` as `expectedRevision` for edits and removals. Use `"op": "remove"` without Markdown for deletion. The gateway must authorize writes and supplies tenant, source and reader permissions. A dry run reserves nothing. Writes are atomic per document. Reconcile interrupted batches before resubmitting.

`Workflow` accepts named `Step` instances. Each step receives the previous step's state. A false `when` selects `otherwise` or skips the step. Use `flow.run(initial, cancelled=event.is_set)` to check a `threading.Event` between callbacks. Cancellation raises `concurrent.futures.CancelledError` and cannot interrupt an active HTTP call. A failed step stops execution and raises `StepError` with `step` and `__cause__`. Use fresh mutable state per run. Steps run in your process without persistence, retries or rollback.

## 中文说明

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Python 任务可以同步员工手册，并核对回答是否引用了最新版本。员工询问请假截止时间时，宿主可将现有请假 API 封装为需授权的工具，供 Agent 查询申请记录，再用[经宿主审核的 DSH 时钟插件](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-catalog.md#项目接入)获取当前时间。

Python 3.10 及以上版本可用，同步客户端仅依赖标准库。工作流在本地编排，通过 HTTP 调用 Node.js 网关，可直接接收 JSON 结果或通过 SSE 获取进度。网关运行 DSH，管理模型凭据、业务工具、会话记忆和租户权限。

在仓库根目录运行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `npm run serve`。另开终端，激活 Python 虚拟环境，运行上方的安装命令和 `examples/support.py` 示例。示例使用合成订单，检查订单查询、知识检索、带引用的回答、团队委派和两轮 SSE 对话，并验证新线程无法沿用前一线程的订单号。

示例默认使用 `http://127.0.0.1:8787` 和 `demo-session`，可通过 `DSH_APP_URL` 与 `DSH_APP_SESSION` 覆盖。接入自己的服务时，调用 `Client(base_url, session)`，地址省略 `/v1`，会话令牌省略 `Bearer` 前缀。明文 HTTP 和公开演示令牌仅限回环地址。客户端拒绝重定向，不自动重试。

上表中的六个方法返回带类型声明的字典或字典列表，字段与网关 JSON 一致。用量缺失时 `usage` 或 `cacheReadTokens` 为 `None`。传入 `on_status` 可启用 SSE，回调依次接收开始状态 `processing` 和可选心跳 `heartbeat`。回调应尽快返回，最终结果从方法返回值读取。

捕获 `ClientError` 可检查 `status` 和 `code`。尚未收到响应时状态为 `None`。收到 HTTP 200 后仍可能出现流内错误。若缺少终态事件，客户端报告 `INCOMPLETE_STREAM`。超时或断连后先核对业务操作是否已执行，再决定是否重新提交。构造参数 `timeout` 默认 65 秒，限制套接字阻塞时间，并在读取事件行之间和返回前检查耗时。`max_response_bytes` 默认 4 MiB，包含全部心跳。日志中请勿写入凭据和敏感结果。

### 定义工作流并写入知识库

在仓库根目录用 `npm run serve -- --editing` 启动演示网关。另开终端激活虚拟环境，执行 `DSH_APP_SESSION=demo-editor python3 clients/python/examples/workflow.py`。示例预演并发布一篇测试文档，检索核对版本，再跑一次流程确认内容相同时跳过写入，最后按版本删除。

`client.sync` 每批接收 1 至 100 个不同的文档 ID，租户、来源、读者和写入权限由网关决定。`dry_run=True` 只预演，不锁定版本。提交后保存 `report["results"][i]["revision"]`，修改或删除时传入 `expectedRevision`。删除使用 `"op": "remove"`，省略 Markdown。每篇文档单独提交，批次中断后应先核对实际写入结果。

`Workflow` 按顺序组合具名的 `Step`，每步接收上一步返回的状态。`when` 为假时执行 `otherwise`，缺省时跳过该步。可向 `flow.run` 传入 `cancelled=event.is_set`，在回调之间检查取消并抛出 `concurrent.futures.CancelledError`，进行中的 HTTP 请求仍受超时控制。遇错时流程停止，通过 `StepError.step` 查看步骤名，`__cause__` 查看原始异常。每次运行应提供独立的可变状态。流程在 Python 进程内执行，无自动持久化、重试或回滚。
