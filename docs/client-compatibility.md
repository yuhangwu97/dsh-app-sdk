# Client compatibility · 客户端兼容性

[中文说明](#中文说明) · [Composed OpenAPI](composed.openapi.json) · [Approval inbox](#approval-inbox) · [Background tasks](#background-tasks) · [Original gateway](http.md) · [Source and releases](distribution.md)

## Choose a runtime

The composed-turn examples below target the **v0.7.0 source tag**. The SDK, [standalone browser client](light-client.en.md) and Python source use v0.7.0. Install Python from source and use the Go module tag v0.4.0. Check [distribution](distribution.md) for each package. The `/v1` path identifies the HTTP contract independently of package versions.

The [office preset](business.en.md) adds eight queries and seven approval-backed actions on the v0.7.0 server. TypeScript, Go and Python callers use their existing `POST /v1/app` methods across all six domains. The gateway holds business credentials, checks access and handles review by a separate authorized user.

Enable `conversations` on a v0.7.0 preset app for interactive questions, conversation recovery and approval receipts. The TypeScript client uses [POST /v1/conversations](conversations.openapi.json). See the [refund example](refund.en.md). Existing Go and Python methods continue to use `POST /v1/app` for composed turns.

| Client | Minimum runtime | JSON for one composed turn | SSE for one composed turn |
| --- | --- | --- | --- |
| [TypeScript](composed-app.en.md) | Node.js 24.9 for the host, Fetch and Streams for the browser | `createClient({mode: 'app', baseURL, token}).run(input)` | `for await (const event of client.stream(input))` |
| [Go](../clients/go/README.md) | Go 1.22 | `client.RunApp(ctx, dshapp.AppRequest{Input: input})` | Add one `func(dshapp.AppEvent)` argument |
| [Python](../clients/python/README.md) | Python 3.10 | `client.run_app(question)` | `client.run_app(question, on_event=handler)` |
| Python asyncio | Python 3.10 | `await client.run_app(question)` | `await client.run_app(question, on_event=handler)` awaits async handlers in order |

The [application host](composed-app.md) mounts `POST /v1/app` when it calls `createApp` without a mode. Supply the trusted base URL without `/v1` and a raw session token. The browser client calls its token provider on every request. Go and Python clients keep one session per instance. Create a new instance when switching sessions.

## Approval inbox

The 0.8.0 server already serves `POST /v1/inbox` when the office app enables `inbox`. TypeScript exposes `client.inbox` in app mode. The Go and Python columns show the target API for the `main` source additions. See the [inbox guide](inbox.en.md) and [OpenAPI contract](inbox.openapi.json).

| Operation · 操作 | TypeScript `client.inbox` | Go `Client` | Python `Client` / `AsyncDshClient` |
| --- | --- | --- | --- |
| List · 列表 | `list(filter?)` | `ListInbox(ctx, InboxFilter)` | `list_inbox` |
| Get · 查原单 | `get(runId)` | `GetInbox(ctx, runID)` | `get_inbox` |
| Review · 审批或核单 | `review(runId, { decision, comment?, expectedRevision? })` | `ReviewInbox(ctx, runID, InboxDecision)` | `review_inbox(run_id, decision, expected_revision=revision)` |
| Assign · 转交 | `assign(runId, assignee, options?)` | `AssignInbox(ctx, runID, assignee[, expectedRevision])` | `assign_inbox(run_id, assignee, expected_revision=revision)` |
| Withdraw · 撤回 | `withdraw(runId, options?)` | `WithdrawInbox(ctx, runID[, expectedRevision])` | `withdraw_inbox(run_id, expected_revision=revision)` |

- Use the original approval `runId` for inbox operations. Use `taskId` for `/v1/tasks`. Continue pagination with the same filter while the inbox returns a `cursor`, even if `items` is empty.
- Upgrade the server before enabling revision checks. Pass the displayed item's `revision` unchanged as the optional top-level `expectedRevision` on `review`, `assign` or `withdraw` to bind the action to that snapshot. Both values are opaque nonblank strings up to 128 UTF-16 code units. Go reads `InboxItem.Revision` and sets `InboxDecision.ExpectedRevision` for review. TypeScript puts `expectedRevision` in `options` for assign and withdraw. Omit the precondition by default, including when an older server returns no `revision`.
- On HTTP 409 `REVISION_CONFLICT`, reload the original `runId` and require fresh human confirmation before another write. Never drop the revision and resend after a conflict or other failure.
- After a conflict, timeout or interrupted write, read the original item with `get`. For `running` with `canResume: true`, the final reviewer can explicitly approve to continue before dispatch. For ordinary `running`, the final reviewer can reconcile after the original call ends to read the downstream receipt. Never automatically resend a write.

## Background tasks

Use the client and gateway from the same `main` commit and explicitly mount `POST /v1/tasks` on the gateway. All four actions use JSON. In the TypeScript column, `tasks` is `client.tasks` in app mode or the client returned by `createTaskClient`.

| Action · 操作 | TypeScript | Go `Client` | Python `Client` | Python `AsyncDshClient` |
| --- | --- | --- | --- | --- |
| `start` · 提交 | `await tasks.start({ taskId, input })` | `client.StartTask(ctx, taskID, dshapp.AppRequest{Input: input})` | `client.start_task(task_id, input)` | `await async_client.start_task(task_id, input)` |
| `status` · 查状态 | `await tasks.status(taskId)` | `client.TaskStatus(ctx, taskID)` | `client.task_status(task_id)` | `await async_client.task_status(task_id)` |
| `cancel` · 请求取消 | `await tasks.cancel(taskId)` | `client.CancelTask(ctx, taskID)` | `client.cancel_task(task_id)` | `await async_client.cancel_task(task_id)` |
| `result` · 读结果 | `await tasks.result(taskId)` | `client.TaskResult(ctx, taskID)` | `client.task_result(task_id)` | `await async_client.task_result(task_id)` |

Save the `taskId` before submitting. After a disconnect or timeout, check status with the original ID and the same authenticated identity. Clients never resend the submission automatically. For polling, use TypeScript’s `tasks.open(taskId).watch()` async iterator. Go and Python expose single status reads. See the [task client guide](task-client.en.md).

## Verify a checkout

From the repository root, start the [loopback example server](../examples/app-server.mjs). It uses a scripted model and a synthetic `demo` session.

```sh
npm ci --ignore-scripts
npm run build
node examples/app-server.mjs
```

In another terminal at the root, choose one command per turn. The [Go example](../clients/go/examples/composed/main.go) and [Python example](../clients/python/examples/composed.py) connect to `http://127.0.0.1:4319`, send only `input` and default to SSE. Add `--json` to any command for JSON. Stop the server with Ctrl+C when done.

```sh
(cd clients/go && go run ./examples/composed)
PYTHONPATH=clients/python python3 clients/python/examples/composed.py
PYTHONPATH=clients/python python3 clients/python/examples/composed.py --async
```

Expect `run.start`, one or more `text.delta` events, `usage`, then `run.finish` with a seven-day return policy. This example does not exercise tools, citations or approvals.

## Compatibility policy for the v1 contract

The [composed OpenAPI document](composed.openapi.json) records the HTTP version in `info.x-dsh-contract-version` independently of the SDK version. Its `x-sse-events` maps wire event names to their JSON data schemas. The current handler reports `X-DSH-App-Version: 1`. Existing clients can omit the request header. Sending a different major to this handler returns HTTP 400 and `INVALID_INPUT` before starting a run. Earlier handlers may omit or ignore this header. Check a deployment before relying on it.

- Keep the method, path, bearer session, request fields, response discriminants and [event meanings](runtime-events.md) stable for existing callers. Add optional capabilities through explicit opt-in. Incompatible field changes, required inputs or new mandatory frames need a versioned route or negotiated contract. Keep the previous route during migration. Pin a tag or commit per SDK and check the server route before upgrading callers.
- A call sends nonblank `input`. Send `thread` only with memory and always supply it there (up to 256 UTF-16 code units). A distinct `query` is optional with knowledge. Go omits empty optional strings. Python omits `None`. The host validates the configured capabilities. Keep model choice, tool registration, structured `generate` and approval `resume` on the trusted host.
- A `completed` result includes `text`, `receipts`, `citations`, `modelCalls` and nullable `usage`. A `pending_approval` result carries a UUID `runId` and `approval.tool` / `approval.message`. Pass that ID to the host review flow. No final answer is available yet.
- SSE starts with `status`, can carry `heartbeat` and `progress`, then ends in `response` or `error`. Clients hide heartbeats and project public fields. They check EOF and any preview against the completed text before emitting citations, usage and `run.finish` or delivering `approval.required`. Treat previews as provisional. Discard them on `run.error`. Do not retry an interrupted write or fall back to another operation. Check the original receipt first.
- The browser stream reports failures through `run.error`. Go and Python also return an error or raise `ClientError`, even for HTTP 200. Context cancellation in Go and task cancellation in Python retain native semantics. Keep callbacks short and treat their arguments as read-only. The default response limit is 4 MiB. Go uses a 90-second HTTP timeout, Python defaults to 65 seconds, and the browser allows 90 seconds between reads. Transport-specific error codes can differ.

## Other entry points

| Capability | Node.js host | Go | Python |
| --- | --- | --- | --- |
| Six [original operations](openapi.json) | `run`, `chat`, `team`, `search`, `ask`, `sync` on the configured gateway | `Run`, `Chat`, `Team`, `Search`, `Ask`, `Sync` | `Client` and `AsyncDshClient` expose all six |
| [Partial sync receipts](sync.md#conflict-receipts) | Opt in with `reportPartial` | `SyncRequest.ReportPartial`, `APIError.Completed` | `report_partial=True`, `SyncConflictError.completed` |
| [Probes and tracing](observability.md) | Optional health, readiness and metrics routes, `X-Request-Id` | `Healthz`, `Readyz`, `Metrics`, `WithRequestID` | `healthz`, `readyz`, `metrics`, `request_id` |
| Local orchestration | `createAgent`, `dag`, `durableWorkflow` | `NewAgent`, `Workflow`, `Parallel`, `NewDurableWorkflow` | `create_agent`, `Workflow`, `AsyncWorkflow`, `durable_workflow` |

The original six operations keep their existing response types and progress callbacks. Their listeners do not automatically mount `/v1/app`. The composed listener does not implicitly enable sync, probes or other gateway routes. Go and Python also have standard-library in-process tools, knowledge and durable workflows. Those APIs are independent of the Node.js composed host. Local DSH bridges require a DSH subprocess.

## 中文说明

**版本选择**。上方组合应用示例中，主包、[独立客户端](light-client.md)和 Python 源码使用 v0.7.0，Go 使用模块标签 v0.4.0，Python 从源码安装。各语言发布状态见[分发记录](distribution.md#中文说明)。原有六项网关操作继续使用既有方法、结果和进度回调。组合入口仍使用 `POST /v1/app`。

**办公智能体**。v0.7.0 服务端在 [office 预设](business.md)中提供八个查询和七个审批写操作。TypeScript、Go 和 Python 客户端沿用 `POST /v1/app` 访问六个业务场景。网关持有业务凭据、校验权限，并由另一位获权用户审批。

**会话扩展**。在 v0.7.0 的预设应用中启用 `conversations` 后，TypeScript 客户端可以经 [POST /v1/conversations](conversations.openapi.json) 处理追问、恢复会话并读取审批回执。见[完整退款示例](refund.md)。Go 与 Python 的组合应用入口继续调用 `/v1/app`。

**审批收件箱**。0.8.0 服务端已有 `POST /v1/inbox`，需在 office 应用中启用 `inbox`。TypeScript 在 app 模式下使用 `client.inbox`，对照表列出 Go 和 Python 在 `main` 源码中新增方法的目标接口。调用时使用原审批单的 `runId`，任务的 `taskId` 用于 `/v1/tasks`。即使 `items` 为空，只要还有 `cursor`，就用相同筛选条件继续翻页。见[三语言方法对照](#approval-inbox)、[使用说明](inbox.md)和 [OpenAPI 契约](inbox.openapi.json)。

**收件箱版本校验**。升级服务端后，审批、转交和撤回可将用户看到的单据 `revision` 原样作为 JSON 顶层 `expectedRevision` 发送，以绑定该快照。两者均为最长 128 个 UTF-16 代码单元的不透明非空白字符串。客户端默认省略该字段，旧服务端未返回 `revision` 时沿用原调用。收到 HTTP 409 `REVISION_CONFLICT` 后先按原 `runId` 查单，再由用户重新确认。冲突或失败后禁止去掉版本重发。

**收件箱恢复**。冲突、超时或写入中断后，先按原 `runId` 查单。`running` 且 `canResume: true` 表示最终审批已记录、业务写入尚未发起，最后一位审批人可明确确认后用 `approve` 继续原单。普通 `running` 表示执行已被领用，原调用结束后由最后一位审批人用 `reconcile` 只读查询下游回执。禁止自动重发写入。

**长任务**。用 `main` 的同一个提交构建客户端和网关，并在网关显式挂载 `POST /v1/tasks`。提交前保存 `taskId`，断线或超时后以同一身份用原 ID 查状态，客户端不会自动重发。Go 和 Python 的状态方法每次读取一次，持续观察使用 TypeScript 的 `watch`。见[调用对照](#background-tasks)和[长任务指南](task-client.md)。

**本机体验**。按[上方命令](#verify-a-checkout)启动服务，另开终端选择 Go、Python 同步或 Python 异步示例。每次仅发送一次请求，默认显示事件，加 `--json` 直接获取结果。示例使用本机回环服务和脚本模型，预期得到七天退货政策。审批、工具和引用需要另行配置。

**协议版本**。组合应用的 [OpenAPI 文件](composed.openapi.json) 用 `info.x-dsh-contract-version` 独立标记 HTTP 契约版本，`x-sse-events` 列出 SSE 各帧的数据结构。当前服务端回传 `X-DSH-App-Version: 1`。旧客户端无需发送该头。指定其他主版本会在运行前收到 HTTP 400 和 `INVALID_INPUT`。较早的服务端可能忽略此头，升级时应先核对服务端。

**兼容原则**。保留现有请求字段、返回状态和事件语义。新增能力由调用方显式选择。需要新增必填字段、变更原字段含义或引入旧客户端无法解析的帧时，应使用新路径或协商版本，并在迁移期保留原路由。升级前先核对服务端挂载方式。原有六项接口与组合应用分别挂载，客户端不会自动切换路由或重发请求。

**调用范围**。服务端省略 `mode` 创建[组合应用](composed-app.md)。调用方传入业务会话和非空 `input`。启用记忆时必须传 `thread`，长度上限为 256 个 UTF-16 代码单元。仅启用知识检索时可指定 `query`。模型、工具、结构化生成和审批恢复由可信宿主管理。Go 和 Python 的进程内 Agent、知识和持久化工作流可独立使用，调用组合应用仍需可访问对应的 HTTP 服务。

**终态处理**。Go 用 `result.Status`，Python 用 `result["status"]` 区分结果。`completed` 可读取正文、引用、工具回执和用量，`pending_approval` 只交付申请单号及审批提示。将 `runId` 带到[宿主审批流程](tool-approval.md)。传回调时接收[应用事件](runtime-events.md)，异步回调按顺序等待。收到 `run.finish` 后用最终正文替换预览。收到 `approval.required` 后本轮已结束。HTTP 200 后仍可能收到 `run.error`，Go 调用方还须检查返回的错误，Python 调用方须处理 `ClientError`。失败时丢弃预览，写入结果未知时先查原单。
