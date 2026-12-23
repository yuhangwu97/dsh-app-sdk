# Build one application · 一个入口接入业务

For multiple capabilities in one request, see [composed applications](composed-app.en.md). This page covers the four explicit modes.

需要同时使用知识库、会话和工具时，请看[组合应用指南](composed-app.md)和[五项常见任务](reference.zh-CN.md#typescript-应用开发速查)。本页介绍四种显式模式。

[中文接入步骤](#中文接入步骤) · [Gateway protocol](http.md) · [Versions](client-compatibility.md) · [Approvals](durable.md)

**Available in `@yuhangwu97/dsh-app-sdk@0.2.0`+ and Go `clients/go/v0.2.0`+.** Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). To try the offline browser demo from a repository checkout, build locally first:

```sh
npm ci --ignore-scripts
npm run build
node examples/templates/web.mjs
```

Open the printed loopback URL. This offline example serves one synthetic course policy and a browser client. No provider credentials, account or database are required. The session and model are demo-only. For an editable starter from `@yuhangwu97/dsh-app-sdk@0.12.0`, run `npx --no-install dsh-app init web my-app` (or `node dist/cli.js init web my-app` in a source checkout), then `cd my-app`, `npm install --ignore-scripts` and `npm start`. Keep the included archive.

## One service, one operation

```ts
import { createServer } from 'node:http'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({ mode: 'ask', tenant, authenticate, model, knowledge })
const { text, citations } = await app.run(session, question)
```

`createApp` is async: call `await createApp(...)`. It resolves to a unified `DshApp` with `handler`, `run`, `generate`, `stream`, `streamText`, `approvalStatus`, `resume`, `listen` and `close`. Single-operation modes serve `run` and `handler`; `generate`, `stream`, `streamText`, `approvalStatus` and `resume` reject with `NOT_CONFIGURED`. See [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

To expose the same instance as an HTTP service, mount `createServer(app.handler).listen(8787, '127.0.0.1')` at startup. A request should use **one** path, either the in-process method or HTTP. Define the app once so concurrency, quota and audit are shared. The app owns no global server, worker pool or background refresh.

The host provides a trusted tenant, model and `authenticate(session)` returning `{tenant, user}` or null. Check application admission in authentication or in `authorizeOperation`. Expect repeated checks, including on revocation. The request cannot supply a model, tool list or identity. Server settings include `maxConcurrent`, `maxModelCalls`, `maxTokens`, `timeoutMs`, `quota` and `audit`. A local script is only used if explicitly supplied. No automatic credential lookup or provider fallback.

| mode | Server configuration | Server call | Sole HTTP path |
| --- | --- | --- | --- |
| run | Optional tools, requiredTools, skills | `app.run(session, input)` | POST /v1/run |
| lookup | One read connector without tenant | `app.run(session, input)` | POST /v1/run |
| ask | Knowledge, optional validateAnswer | `app.run(session, question, { query })` | POST /v1/ask |
| chat | Memory, optional retain | `app.run(session, input, { thread })` | POST /v1/chat |

All calls accept an optional `signal` in the options object. For ask, omit options to use the question as the search query. The facade returns `{text, citations}` for ask and `{text, receipts, modelCalls, usage}` otherwise. The v1 wire format is unchanged, including `answer` for ask. Other paths return 404. For multiple tenants, custom session objects, health probes, raw search, teams or ingestion use the existing [gateway](tenant-gateway.md) with [createHttpHandler](http.md). For a single already-authenticated local prompt, `createAgent` remains available.

## Browser and UI transport

```ts
import { createClient, ClientError } from '@yuhangwu97/dsh-app-sdk/client'

const handbook = createClient({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
const { text, citations } = await handbook.run(question, { signal })
```

Use the trusted gateway origin or mount prefix, without `/v1`. A proxy mounted at `/ai` forwards `/ai/v1/ask` to `/v1/ask`. The token callback returns a current business bearer token, never a provider key. The client omits cookies and refuses redirects. If the application uses HttpOnly cookies, call `app.run` from the existing server instead of copying a cookie into JavaScript. Use HTTPS outside loopback.

For progress use `stream` **in place of** `run`. This example consumes a single request. `status` means processing, not authentication success. `result` is the final verified projection. Heartbeats are internal. The decoder limits response size to 4 MiB and waits at most 90 seconds between reads. Use an AbortSignal for an overall deadline.

```ts
try {
  for await (const event of handbook.stream(question, { signal })) {
    if (event.type === 'status') showProgress()
    else showAnswer(event.result.text, event.result.citations)
  }
} catch (error) {
  if (!(error instanceof ClientError)) throw error
  showFailure(error.code, error.requestId, error.status)
}
```

An SSE error may have HTTP status 200. Client cancellation is reported as `CLIENT_ABORTED`. The gateway may separately report `ABORTED`. Treat an interrupted stream without a complete terminal frame as an unknown outcome. Do not resend writes. `INSUFFICIENT_EVIDENCE` must not trigger an ungrounded fallback. For `MEMORY_CONFLICT` refresh the thread before asking the user how to continue.

### Vercel AI SDK

```tsx
import { useChat } from '@ai-sdk/react'
import { createDshTransport } from '@yuhangwu97/dsh-app-sdk/vercel'

const transport = createDshTransport({ mode: 'ask', baseURL: '/ai', token: getSessionToken })

export function useHandbook() {
  return useChat({ transport })
}
```

The optional adapter is structurally compatible with `ChatTransport<UIMessage>` (type checked against `ai@7.1.14`). Supply React and AI SDK packages in your own UI. The DSH client imports neither. Use `mode: 'chat'` to map chatId to the server thread. Only the last new user text is sent. Attachments, regeneration and tool decisions are unsupported. The adapter ignores client-supplied history, headers and extra body fields. Reconnect returns null without replay. Observe transient `data-status` via onData, and read `data-citations` from the message parts. A single text delta carries the final checked answer. This is progress streaming, not live model tokens.

## 中文接入步骤

**适用于 `@yuhangwu97/dsh-app-sdk@0.2.0`+（含源码构建）。** 已有服务只需在后端声明一次应用，浏览器调用一次。按项目现状选择下面的例子。

| 我想做什么 | 从仓库根目录运行 | 要替换的依赖 |
| --- | --- | --- |
| 浏览器看答案与引用 | `node examples/templates/web.mjs` | [页面](../examples/templates/web.html)和[服务端](../examples/templates/web.mjs)使用合成数据，仅限回环地址 |
| 对自己的 Markdown 提问 | `HANDBOOK=./examples/templates/handbook.md node examples/templates/knowledge.mjs 差旅报销` | [知识源](../examples/templates/knowledge.mjs)、读者和业务会话 |
| 查本人订单 | `node examples/templates/support.mjs A41` | [订单查询与许可](../examples/templates/support.mjs) |
| 人工审批，丢失响应后查原单 | `node examples/templates/returns.mjs lost-reply` | [持久存储、审批和回执](../examples/templates/returns.mjs) |

上述 web、knowledge、support、returns 也可用 `node dist/cli.js init <模板名> <新目录>` 生成。原有 general、approval、enterprise 等模板保留。knowledge、support 默认离线。只有确实获准发送输入与资料时才设置 `USE_DEEPSEEK=1` 并在服务端配置 `DEEPSEEK_API_KEY`，可能产生模型费用。web、returns 始终离线。

### 查询业务记录

```ts
import { createApp, z } from '@yuhangwu97/dsh-app-sdk/app'

const orders = await createApp({
  mode: 'lookup', tenant, authenticate, model,
  lookup: {
    name: 'order', description: '按订单编号查询可退天数',
    output: z.object({ days: z.int().nonnegative() }),
    authorize: (who, id) => canReadOrder(who, id),
    read: (id, { principal, signal }) => readOrder(id, principal, signal),
  },
})
const reply = await orders.run(session, '订单 A41 还能退吗？')
```

`lookup` 自动绑定应用租户、id 输入、获权检查、输出字段和必要工具回执。工具成功回执记录工具名，不能证明模型正确解读数值。订单归属和资格必须由业务服务按本人身份核定。需要多个工具时选择 `mode: 'run'`，传现有 `tools` 和 `requiredTools`。

### 带引用问答与多轮会话

```ts
import { createApp, createMemory } from '@yuhangwu97/dsh-app-sdk/app'

const handbook = await createApp({ mode: 'ask', tenant, authenticate, model, knowledge })
const answer = await handbook.run(session, '退课申请何时截止？', { query: '退课', signal })

const chat = await createApp({
  mode: 'chat', tenant, authenticate, model,
  memory: createMemory({ store, maxTurns: 6 }),
  retain: redactBeforeSaving,
})
const message = await chat.run(session, input, { thread, signal })
```

`knowledge` 必须按租户和当前读者过滤，返回稳定的 id、revision 和 text。`ask` 复核发给模型的全部依据，包括未引用的段落。省略 query 就用问题本身检索。`chat` 的 retain 只返回获准保存的 `{user, assistant?}` 或 null，不配置时只读历史。生产环境使用按租户隔离的持久化 store。多个 createApp 实例的并发上限分别计算。

网页使用上面的 `createClient`。`token` 每次取业务会话，`baseURL` 为受信任服务前缀。`run` 和 `stream` 二选一。进度流不提前下发未校验草稿，HTTP 200 后仍可能收到错误。`ClientError` 包含 code 和可用的 status、requestId。本地取消返回 `CLIENT_ABORTED`，不会回滚已发生的业务写入。

### 审批后核对业务回执

新模板 `returns` 展示申请、独立审批、提交和查回执。传 `pending`、`reject`、`approve` 或 `lost-reply` 查看四种操作。业务方负责校验申请人和审批人、订单版本、幂等键和正式结果，模板不引入新的 HTTP 审批接口。

1. 服务端从业务记录取得申请人和 runId，从当前会话取得审批人。禁止从用户消息直接采信金额、审批身份和执行步骤。
2. `review` 批准后推进提交，无需再调用一次 resume。拒绝时不提交。
3. 响应丢失时保留 running 状态。确认原尝试已停止后，按原 step、attempt 和幂等键执行 reconcile。权威回执为空时保持待核对，不重发申请。
4. 只有 completed 才读取正式结果。演示使用内存，真实部署换用 [PostgreSQL 检查点](postgres.md) 和下游持久幂等账本。详见[恢复语义](durable.md)。

Go 的 `client.AskQuestion(ctx, question)` 与 Python 的 `client.ask_question(question)` 复用已有 `/v1/ask`。需要分别传入检索词和问题时仍用原 Ask 或 ask。参见 [Go](../clients/go/examples/ask/main.go) 和 [Python](../clients/python/examples/ask.py)。
