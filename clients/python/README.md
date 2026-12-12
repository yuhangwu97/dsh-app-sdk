# Python client

[中文说明](#中文说明) · [Gateway contract](../../docs/http.md) · [Runnable example](examples/support.py)

Use Python 3.10+ to call the DSH App SDK gateway. The synchronous client has no runtime dependencies outside the standard library. The Node.js gateway runs DSH and controls model credentials, tools, memory and tenant access.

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

The result types are `TypedDict` definitions with the gateway's original JSON field names. Both `usage` and its `cacheReadTokens` count can be `None` when unavailable.

Every method accepts an optional `on_status` callback. Passing it requests SSE. The callback runs synchronously and receives `"processing"` or `"heartbeat"`. Keep it short. The method returns the checked final result. An SSE error may have HTTP status 200. Before a response arrives, `ClientError.status` is `None`. A clean stream ending without a terminal event raises `INCOMPLETE_STREAM`. Check downstream state before resubmitting interrupted work.

The client uses direct HTTPS connections and accepts plain HTTP on loopback. It refuses redirects and never retries requests. Set `timeout` in seconds (default 65) and `max_response_bytes` (default 4 MiB) on the constructor. The socket timeout bounds blocking I/O. The client also checks elapsed time between SSE lines and before returning. The size limit covers the entire response including heartbeats. Avoid logging session tokens or sensitive output.

Run offline tests from the repository root.

```sh
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=clients/python python3 -m unittest discover -s clients/python/tests -v
```

## 中文说明

Python 3.10 及以上版本可用，运行时只依赖标准库。Python 调用 HTTP 网关，Node.js 服务负责 DSH、模型凭据、业务工具、会话记忆和租户授权。

在仓库根目录运行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `npm run serve`。另开终端，激活 Python 虚拟环境，运行上方的安装命令和 `examples/support.py` 示例。示例使用合成订单，检查订单查询、知识检索、带引用的回答、团队委派和两轮 SSE 对话，并验证新线程无法沿用前一线程的订单号。

示例默认使用 `http://127.0.0.1:8787` 和 `demo-session`，可通过 `DSH_APP_URL` 与 `DSH_APP_SESSION` 覆盖。接入自己的服务时，调用 `Client(base_url, session)`，地址省略 `/v1`，会话令牌省略 `Bearer` 前缀。明文 HTTP 和公开演示令牌仅限回环地址。客户端拒绝重定向，不自动重试。

上表中的五个方法返回带类型声明的字典或字典列表，字段与网关 JSON 一致。用量缺失时 `usage` 或 `cacheReadTokens` 为 `None`。传入 `on_status` 可启用 SSE，回调依次接收开始状态 `processing` 和可选心跳 `heartbeat`。回调应尽快返回，最终结果从方法返回值读取。

捕获 `ClientError` 可检查 `status` 和 `code`。尚未收到响应时状态为 `None`。收到 HTTP 200 后仍可能出现流内错误。若缺少终态事件，客户端报告 `INCOMPLETE_STREAM`。超时或断连后先核对业务操作是否已执行，再决定是否重新提交。构造参数 `timeout` 默认 65 秒，限制套接字阻塞时间，并在读取事件行之间和返回前检查耗时。`max_response_bytes` 默认 4 MiB，包含全部心跳。日志中请勿写入凭据和敏感结果。
