# Serve a tenant gateway over HTTP

For applications created without a mode, see the separate [POST /v1/app contract](composed.openapi.json) and [browser example](../examples/composed.mjs). The tenant gateway below keeps its original routes.

[中文说明](#中文说明) · [Offline server](../examples/server.mjs) · [HTTP tests](../test/http.test.mjs)

[OpenAPI 3.1](openapi.json) · [Go SDK](../clients/go/README.md) · [Python SDK](../clients/python/README.md)

## Try the loopback demo

From a checkout with dependencies installed, run `npm run serve`. In another terminal, try the requests below. The demo uses synthetic data, a scripted local model, a real DSH runtime and a read-only order tool. It needs no model key.

```sh
base=http://127.0.0.1:8787
auth='Authorization: Bearer demo-session'
json='Content-Type: application/json'

curl -sS "$base/v1/run" -H "$auth" -H "$json" -d '{"input":"Check order A41"}'
curl -sS "$base/v1/search" -H "$auth" -H "$json" -d '{"query":"returns","limit":1}'
curl -sSN "$base/v1/ask" -H "$auth" -H "$json" -H 'Accept: text/event-stream' \
  -d '{"query":"returns","question":"How long do I have to return an order?"}'
curl -sS "$base/v1/chat" -H "$auth" -H "$json" -d '{"thread":"ticket","input":"Remember order A41"}'
curl -sS "$base/v1/chat" -H "$auth" -H "$json" -d '{"thread":"ticket","input":"When was it delivered?"}'
curl -sS "$base/v1/team" -H "$auth" -H "$json" -d '{"input":"Check order A41"}'
```

The [demo supervisor](agent-team.md) recognizes the sample order A41. The exact phrase `Remember order A41` saves its ID in the selected thread. Call `/v1/team` with the ID in the request because it has no chat history.

Restart with `npm run serve -- --plugins` to load the trusted [manifest](../examples/plugins.json). The order request then calls the calculator as well. Set `PORT=0` to choose a free port and use the printed URL. Tests can import `startDemoServer({ port: 0, plugins: true })` and close the returned Node server after use.

## Mount the handler

Pass an existing [tenant gateway](tenant-gateway.md) configured with `createTenantGateway<string>(...)`. It resolves the bearer token through your session store on each authorization check. The server owns tenant configuration, tools and plugins.

```ts
import { createServer } from 'node:http'
import { createHttpHandler } from '@yuhangwu97/dsh-app-sdk/gateway'

// gateway is your configured createTenantGateway<string> instance.
const handler = createHttpHandler(gateway, {
  maxBodyBytes: 65_536,
  timeoutMs: 60_000,
  heartbeatMs: 15_000,
})
createServer(handler).listen(8787, '127.0.0.1')
```

The options shown are defaults. Send one `Authorization: Bearer <session>` header and uncompressed UTF-8 `application/json`. The handler rejects extra body fields, query strings, invalid text and duplicate authorization headers. It ignores identity hints such as `X-User`.

| POST path | JSON body | Successful JSON |
| --- | --- | --- |
| `/v1/run` | `{"input":"Check order A41"}` | `text`, business tool names in `receipts`, `executedTools`, `modelCalls` and [usage](model-usage.md) |
| `/v1/chat` | `{"thread":"case-42","input":"What next?"}` | Same public fields as `/v1/run`. The gateway manages conversation history. |
| `/v1/team` | `{"input":"Check stock and shipping"}` | Same public fields as `/v1/run`. The server chooses the team and delegation limits. |
| `/v1/search` | `{"query":"returns","limit":1}` | Array of `{id, revision, text}`. Optional integer limit from 1 to 50, default 5. |
| `/v1/ask` | `{"query":"returns","question":"How long?"}` | `{answer, citations}` with host-verified `{id, revision}` entries |
| `/v1/sync` | `{"dryRun":true,"changes":[{"op":"upsert","id":"manual","markdown":"New text"}]}` | [Sync report](enterprise.md) with counts, IDs and revisions |

Knowledge writes, chat and team are optional. Gateways implementing only `run`, `search` and `ask` continue to work. Enable `memory` or `team` on the tenant before calling the corresponding route. Chat reads existing memory by default. Set the tenant's `retain` callback to select which text to save after each turn. Keep the same nonblank thread identifier (up to 256 characters) across related turns. It selects a conversation within the authenticated account. The client cannot supply stored turns, preferences, agent selection or delegation budgets. The handler omits trace records, delegation details and memory snapshots from both JSON and event responses.

| HTTP | Error code | Client action |
| --- | --- | --- |
| 429 | `QUOTA_EXCEEDED` | The shared [tenant allowance](quota.md) is spent. Do not automatically retry writes. |
| 409 | `REVISION_CONFLICT` | On `/v1/sync` with `reportPartial: true`, reconcile [the processed prefix](sync.md#conflict-receipts) before retrying. |
| 409 | `MEMORY_CONFLICT` | Another operation changed memory. Reconcile the conversation before resubmitting. |
| 502 | `DELEGATION_LIMIT` | The team reached its delegation budget. Review the task and host policy. |
| 503 | `NOT_CONFIGURED` | The selected capability is unavailable. Check the tenant configuration. |

Failures have the shape `{"error":{"code":"DENIED"}}`. Only allowlisted codes leave the handler. JSON responses use 400 for invalid requests, 401 for missing or malformed credentials, 403 for denied access, 404 or 405 for routing errors, 413 for size, 415 for media type, 422 for insufficient evidence and 429 for tenant saturation or exhausted quota. Unexpected failures return 500, upstream and configuration failures can return 502 or 503, and timeouts return 504.

## Read progress events

Send `Accept: text/event-stream` on any of the six POST requests. Use a streaming HTTP client such as `fetch` or `curl -N`. Inspect the response content type first. Errors before the stream starts use normal JSON and an HTTP error status.

```text
event: status
data: {"status":"processing"}

event: heartbeat
data: {}

event: response
data: {"answer":"Returns are accepted within 7 days of delivery.","citations":[{"id":"returns#p1","revision":"1"}]}
```

HTTP 200 and `status` indicate only that the request passed transport validation. Authentication can still fail. Heartbeats are optional. The terminal event is either `response` or `error`, with the same JSON payload as the corresponding ordinary response. Treat a disconnect before that event as an unknown outcome. The stream carries progress only until the gateway finishes its checks. There are no token deltas, intermediate drafts, raw tool arguments or traces. For non-composed clients (`run`, `chat`, `team`, `search`, `ask`, `sync`), Go and Python apply the same strict validation as the browser/JS parser: `{"status":"processing"}` first, `{}` heartbeats, one terminal `response`/`error`, comments or blank lines only after `response` until clean EOF, `INVALID_RESPONSE` for violations and `INCOMPLETE_STREAM` before a terminal frame; a terminal `error` resolves immediately without draining the tail, and `progress` is composed-app only.

The deadline starts after the request headers arrive and includes body upload. Timeouts and disconnections abort the signal passed to the gateway. Host callbacks must cooperate with cancellation. A timed-out action may already have changed external state. Reconcile before retrying writes.

Keep the public demo token on loopback. For deployment, configure TLS, header and connection limits, rate limits, log redaction and isolation in your infrastructure. Use a read-only gateway for document Q&A. Treat final text as untrusted content and give tools access only to data the authenticated user may receive. Response shape validation cannot detect secrets embedded in otherwise valid text.

## 中文说明

安装项目依赖后运行 `npm run serve`，在另一终端执行文首的命令。示例仅监听本机，使用公开演示凭据和脚本模型，实际运行 DSH、只读订单工具与知识检索。运行 `npm run serve -- --plugins` 会加载示例插件，并在查询 A41 时调用计算器。设置 `PORT=0` 可分配临时端口。

业务服务可把已配置的 `createTenantGateway<string>` 传入 `createHttpHandler(gateway)`。身份只来自服务端核验的 Bearer 会话。请求体只接受表中的字段，默认上限 64 KiB。普通请求返回 JSON。六条路由都支持 `Accept: text/event-stream`，客户端先检查响应类型。请求格式错误仍返回普通 JSON。进入事件流后，HTTP 200 和 `status` 只表示开始处理，权限仍可能被拒绝。默认每 15 秒发送心跳。以最终的 `response` 或 `error` 判断结果。此接口提供处理进度，不逐字输出模型草稿。

写入接口 `/v1/sync` 默认关闭。请求可选 `reportPartial: true`，版本冲突返回 409 `REVISION_CONFLICT`，写入期间的冲突附带[逐项回执](sync.md#中文指南)。开启方式、版本校验与权限边界请看[企业接入](enterprise.md#中文说明)。

演示服务仅支持示例订单 A41。用 `Remember order A41` 记住订单号后，可在同一线程省略编号继续提问。直接调用 `/v1/team` 时仍需带上编号。

`/v1/chat` 只接受 `thread` 和 `input`。同一用户的多轮对话复用同一个非空线程标识，最长 256 个字符。启用 `memory` 后默认只读历史，需在租户端设置 `retain` 回调选择要保存的文本。`/v1/team` 只接受 `input`。历史、偏好、成员选择和委派预算由服务端管理。两个接口沿用 `/v1/run` 的响应字段，过滤执行轨迹、委派明细和记忆快照。旧网关仍可使用原有三条路由。普通请求遇到未配置能力返回 503，记忆并发冲突返回 409，超出委派预算返回 502。发生冲突时先核对会话状态，避免重复提交。

默认超时 60 秒，包含请求体上传。超时或断连会向网关发送取消信号。业务工具必须主动响应取消，写入结果不明时先核对业务记录。正式接入需配置 TLS、限流、日志脱敏和独立运行环境。知识问答优先使用只读工具。最终文本仍需按业务规则审核，字段校验无法判断文本内是否含有敏感信息。

## Live document check

From the source checkout, configure a loopback streaming model using [the live setup](live-evaluation.md). Run `npm run test:http:live`. The test imports two DOCX fixtures per tenant, starts a local server on an ephemeral port, checks a JSON answer and an SSE answer, validates citations and checks denial after logout. For database-backed retrieval, also configure [the disposable test database](postgres.md#local-evaluation) and run `npm run test:http:live -- --postgres`.

使用本机模型服务时，可按[联调说明](live-evaluation.md#真实模型联调)设置模型地址和模型名，然后运行 `npm run test:http:live`。示例将不同租户的 Word 文档分别导入知识库，检查普通响应、事件流、引用和登出后的访问限制。追加 `-- --postgres` 可切换到专用 PostgreSQL 测试实例。
