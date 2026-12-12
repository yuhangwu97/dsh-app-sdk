# Serve a tenant gateway over HTTP

[中文说明](#中文说明) · [Offline server](../examples/server.mjs) · [HTTP tests](../test/http.test.mjs)

## Try the loopback demo

From a checkout with dependencies installed, run `npm run serve`. In another terminal, try the three requests below. The demo uses synthetic data, a scripted local model, a real DSH runtime and a read-only order tool. It needs no model key.

```sh
base=http://127.0.0.1:8787
auth='Authorization: Bearer demo-session'
json='Content-Type: application/json'

curl -sS "$base/v1/run" -H "$auth" -H "$json" -d '{"input":"Check order A41"}'
curl -sS "$base/v1/search" -H "$auth" -H "$json" -d '{"query":"returns","limit":1}'
curl -sSN "$base/v1/ask" -H "$auth" -H "$json" -H 'Accept: text/event-stream' \
  -d '{"query":"returns","question":"How long do I have to return an order?"}'
```

Restart with `npm run serve -- --plugins` to load the trusted [manifest](../examples/plugins.json). The order request then calls the calculator as well. Set `PORT=0` to choose a free port and use the printed URL. Tests can import `startDemoServer({ port: 0, plugins: true })` and close the returned Node server after use.

## Mount the handler

Pass an existing [tenant gateway](tenant-gateway.md) configured with `createTenantGateway<string>(...)`. It resolves the bearer token through your session store on each authorization check. The server owns tenant configuration, tools and plugins.

```ts
import { createServer } from 'node:http'
import { createHttpHandler } from '@yuhangwu97/dsh-app-sdk'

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
| `/v1/search` | `{"query":"returns","limit":1}` | Array of `{id, revision, text}`. Optional integer limit from 1 to 50, default 5. |
| `/v1/ask` | `{"query":"returns","question":"How long?"}` | `{answer, citations}` with host-verified `{id, revision}` entries |

Failures have the shape `{"error":{"code":"DENIED"}}`. Only allowlisted codes leave the handler. JSON responses use 400 for invalid requests, 401 for missing or malformed credentials, 403 for denied access, 404 or 405 for routing errors, 413 for size, 415 for media type, 422 for insufficient evidence and 429 for tenant saturation. Unexpected failures return 500, upstream and configuration failures can return 502 or 503, and timeouts return 504.

## Read progress events

Send `Accept: text/event-stream` on any of the three POST requests. Use a streaming HTTP client such as `fetch` or `curl -N`. Inspect the response content type first. Errors before the stream starts use normal JSON and an HTTP error status.

```text
event: status
data: {"status":"processing"}

event: heartbeat
data: {}

event: response
data: {"answer":"Returns are accepted within 7 days of delivery.","citations":[{"id":"returns#p1","revision":"1"}]}
```

HTTP 200 and `status` indicate only that the request passed transport validation. Authentication can still fail. Heartbeats are optional. The terminal event is either `response` or `error`, with the same JSON payload as the corresponding ordinary response. Treat a disconnect before that event as an unknown outcome. The stream carries progress only until the gateway finishes its checks. There are no token deltas, intermediate drafts, raw tool arguments or traces.

The deadline starts after the request headers arrive and includes body upload. Timeouts and disconnections abort the signal passed to the gateway. Host callbacks must cooperate with cancellation. A timed-out action may already have changed external state. Reconcile before retrying writes.

Keep the public demo token on loopback. For deployment, configure TLS, header and connection limits, rate limits, log redaction and isolation in your infrastructure. Use a read-only gateway for document Q&A. Treat final text as untrusted content and give tools access only to data the authenticated user may receive. Response shape validation cannot detect secrets embedded in otherwise valid text.

## 中文说明

安装项目依赖后运行 `npm run serve`，在另一终端执行文首的三条命令。示例仅监听本机，使用公开演示凭据和脚本模型，实际运行 DSH、只读订单工具与知识检索。运行 `npm run serve -- --plugins` 会加载示例插件，并在查询 A41 时调用计算器。设置 `PORT=0` 可分配临时端口。

业务服务可把已配置的 `createTenantGateway<string>` 传入 `createHttpHandler(gateway)`。身份只来自服务端核验的 Bearer 会话。请求体只接受表中的字段，默认上限 64 KiB。普通请求返回 JSON。三条路由都支持 `Accept: text/event-stream`，客户端先检查响应类型。请求格式错误仍返回普通 JSON。进入事件流后，HTTP 200 和 `status` 只表示开始处理，权限仍可能被拒绝。默认每 15 秒发送心跳。以最终的 `response` 或 `error` 判断结果。此接口提供处理进度，不逐字输出模型草稿。

默认超时 60 秒，包含请求体上传。超时或断连会向网关发送取消信号。业务工具必须主动响应取消，写入结果不明时先核对业务记录。正式接入需配置 TLS、限流、日志脱敏和独立运行环境。知识问答优先使用只读工具。最终文本仍需按业务规则审核，字段校验无法判断文本内是否含有敏感信息。

## Live document check

From the source checkout, configure a loopback streaming model using [the live setup](live-evaluation.md). Run `npm run test:http:live`. The test imports two DOCX fixtures per tenant, starts a local server on an ephemeral port, checks a JSON answer and an SSE answer, validates citations and checks denial after logout. For database-backed retrieval, also configure [the disposable test database](postgres.md#local-evaluation) and run `npm run test:http:live -- --postgres`.

使用本机模型服务时，可按[联调说明](live-evaluation.md#真实模型联调)设置模型地址和模型名，然后运行 `npm run test:http:live`。示例将不同租户的 Word 文档分别导入知识库，检查普通响应、事件流、引用和登出后的访问限制。追加 `-- --postgres` 可切换到专用 PostgreSQL 测试实例。
