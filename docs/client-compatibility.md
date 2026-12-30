# Client compatibility · 客户端兼容性

[中文说明](#中文说明) · [Composed OpenAPI](composed.openapi.json) · [Approval inbox](#approval-inbox) · [Background tasks](#background-tasks) · [Conversations and cards](#conversations-and-cards) · [Original gateway](http.md) · [Source and releases](distribution.md)

## Choose a runtime

The composed-turn examples below target the **v0.7.0 source tag**. The SDK, [standalone browser client](light-client.en.md) and Python source use v0.7.0. Install Python from source and use the Go module tag v0.4.0. Check [distribution](distribution.md) for each package. The `/v1` path identifies the HTTP contract independently of package versions.

For `0.12.0`, use the same release (or the same commit) for the client and gateway. Use a Go module replacement, install Python from source, or install the browser package/tarball from that same release. [Go](../clients/go/README.md) · [Python](../clients/python/README.md) · [Browser](../clients/browser/README.md)

The [office preset](business.en.md) adds eight queries and seven approval-backed actions on the v0.7.0 server. TypeScript, Go and Python callers use their existing `POST /v1/app` methods across all six domains. The gateway holds business credentials, checks access and handles review by a separate authorized user.

Enable `conversations` on a v0.7.0 preset app for interactive questions, conversation recovery and approval receipts. The TypeScript client uses [POST /v1/conversations](conversations.openapi.json). See the [refund example](refund.en.md). At those release versions, Go and Python use `POST /v1/app` for composed turns.

| Client | Minimum runtime | JSON for one composed turn | SSE for one composed turn |
| --- | --- | --- | --- |
| [TypeScript](composed-app.en.md) | Node.js 22+ for the host (Node.js `^24.22.3 || >=26.13.1` for the DSH-backed runtime), Fetch and Streams for the browser | `createClient({mode: 'app', baseURL, token}).run(input)` | `for await (const event of client.stream(input))` |
| [Go](../clients/go/README.md) | Go 1.22 | `client.RunApp(ctx, dshapp.AppRequest{Input: input})` | Add one `func(dshapp.AppEvent)` argument |
| [Python](../clients/python/README.md) | Python 3.10 | `client.run_app(question)` | `client.run_app(question, on_event=handler)` |
| Python asyncio | Python 3.10 | `await client.run_app(question)` | `await client.run_app(question, on_event=handler)` awaits async handlers in order |

The [application host](composed-app.md) mounts `POST /v1/app` when it calls `createApp` without a mode. Supply the trusted base URL without `/v1` and a raw session token. The browser client calls its token provider on every request. Go and Python clients keep one session per instance. Create a new instance when switching sessions.

## Approval inbox

The server serves `POST /v1/inbox` when the office app enables `inbox`. TypeScript exposes `client.inbox` in app mode. The Go and Python columns show the target API for the `main` source additions. See the [inbox guide](inbox.en.md) and [OpenAPI contract](inbox.openapi.json).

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

## Conversations and cards

The Go and Python additions in this table target **`main` source only**. The TypeScript column shows the existing `client.conversations` API. Use matching client and gateway source with `conversations` enabled. The six operations use JSON on `POST /v1/conversations`. See the [conversation contract](conversations.openapi.json) and the [in-process host runtime](host-runtime.md).

| Operation · 操作 | TypeScript | Go `Client` | Python `Client` | Python `AsyncDshClient` |
| --- | --- | --- | --- | --- |
| List · 列出会话 | `client.conversations.list()` | `client.ListConversations(ctx)` | `client.list_conversations()` | `await async_client.list_conversations()` |
| Read · 读取会话 | `client.conversations.read(thread)` | `client.ReadConversation(ctx, thread)` | `client.read_conversation(thread)` | `await async_client.read_conversation(thread)` |
| Read one turn · 查原单 | `client.conversations.readTurn(thread, turnId)` | `client.ReadConversationTurn(ctx, thread, turnID)` | `client.read_conversation_turn(thread, turn_id)` | `await async_client.read_conversation_turn(thread, turn_id)` |
| Send · 发起本轮 | `client.conversations.send(thread, input, { turnId })` | `client.SendConversation(ctx, thread, turnID, input)` | `client.send_conversation(thread, input, turn_id=turn_id)` | `await async_client.send_conversation(thread, input, turn_id=turn_id)` |
| Answer · 提交表单 | `client.conversations.answer(thread, turnId, answers, { questionId })` | `client.AnswerConversation(ctx, thread, turnID, questionID, answers)` | `client.answer_conversation(thread, turn_id, answers, question_id=question_id)` | `await async_client.answer_conversation(thread, turn_id, answers, question_id=question_id)` |
| Cancel · 请求取消 | `client.conversations.cancel(thread, turnId)` | `client.CancelConversation(ctx, thread, turnID)` | `client.cancel_conversation(thread, turn_id)` | `await async_client.cancel_conversation(thread, turn_id)` |
| Review · 审批或核单 | `client.conversations.review(thread, turnId, decision, { owner })` | `client.ReviewConversation(ctx, thread, turnID, owner, decision)` | `client.review_conversation(thread, turn_id, decision, owner=owner)` | `await async_client.review_conversation(thread, turn_id, decision, owner=owner)` |
| Cards opt-in · 请求卡片 | `cards: true` in app-mode `createClient` | `client.WithCards()` returns an opted-in copy | `cards=True` on `Client` | `cards=True` on `AsyncDshClient` |

- Save your turn ID before sending. TypeScript and Python can generate one when omitted. If a write is interrupted or times out, read the original turn with the same authorized identity before acting. Avoid automatic retries and keep session tokens, form answers and private file references out of logs.
- Upgrade the gateway first. Contract 1.1 adds an optional `turnId` to `read`. The single-turn methods return `null`, `nil` or `None` for a missing turn. This leaves delivery uncertain. They reject mismatched or extra turns and never fall back to a full transcript. Using memory or historical knowledge retains the full history checks.
- A successful send, answer or cancel snapshot must contain the original turn. Send must also echo its exact input. Treat `INVALID_RESPONSE` as an uncertain outcome and read the original turn. Review continues to return an empty snapshot to the reviewer.
- Answer only the current `waiting_input` question using its `turn.question.id`. An identical replay of the last accepted answer reads the current snapshot. Changed values or a stale question can return 409. Go offers `question.ValidateAnswers(answers)` and Python offers `validate_conversation_answers(question, answers)` for local checks. The gateway validates each submission. Send option values, string arrays for multiselect, and the string `'true'` for a checked confirmation. Omit an optional unchecked confirmation. Upload files separately and send an opaque reference of up to 256 UTF-16 code units. Recheck access to the referenced file on the host.
- A form confirmation records user input only. Cancel requests stop eligible work without undoing committed actions.
- The cards opt-in sends `X-DSH-App-Cards: 1` on `/v1/app` and `/v1/conversations`. A tool-result card requires a matching tool receipt from the same run and the server’s field and display policies. For protected conversations, configure `conversations.authorize` to check both the thread and the resources behind each turn. Restoration also rechecks `cards.*.authorize`. A card supplied by `prepare` alongside a form is display data only.

### Approval, receipts and metering

The conversation turn can carry `approval`, `receipt` and `metering`. Keep accepting older snapshots that omit these fields. Validate known fields explicitly before exposing them and project only allowlisted public fields, including nested objects. Read exact camelCase wire keys. Use omission for absent fields. The only nullable field in these objects is `metering.usage.cacheReadTokens`.

| Turn `status` · 轮次状态 | `approval.status` | `approval.nextAction` | `approval.canResume` |
| --- | --- | --- | --- |
| `pending_approval` | `pending` | `review` | `false` |
| `pending_approval` | `approved` | `resume` | `true` |
| `pending_approval` | `reconciling` | `reconcile` | `false` |
| `completed` | `completed` | `none` | `false` |
| `failed` | `failed_final` | `none` | `false` |
| `rejected` | `rejected` | `none` | `false` |

- When `approval` is present, require the original `runId` and one of the exact combinations above. A separate authorized reviewer uses their own session and the original `thread` and `turnId` in `review`, with the applicant’s user ID as `owner`. For `pending`, use `approve` or `reject`. A successful review returns `turns: []`. The applicant can use `read` to see the authorized status and available metadata. That read performs no dispatch or downstream receipt lookup.
- For `approved`, approval has been recorded and execution is unclaimed. The original approver can explicitly continue the original execution with `decision` set to `reconcile` or `approve`. Once execution is claimed, `reconcile` only checks the original downstream receipt.
- Require `receipt` exactly when `approval.status` is `completed` or `failed_final`, with the same `receipt.status`. A completed receipt may include `reference`, `digest` and `target`. A `failed_final` receipt may include `code`. Each optional value is a nonblank string of at most 1,024 UTF-16 code units.
- `metering` is independent of approval and can appear on a failed turn. Require nonblank `requestId` and `model`, each up to 128 UTF-16 code units. Optional `usage` contains `inputTokens`, `outputTokens`, `totalTokens` and `cacheReadTokens`. Require `totalTokens` to equal input plus output and any non-null `cacheReadTokens` to be at most `inputTokens`. Optional `budget` contains `status` (`held`, `estimated` or `billed`) and `amount` in millionths of CNY. A request definitively known to be unsent has a `billed` budget with `amount: 0`. Every numeric value is an integer from 0 through 9,007,199,254,740,991. Reject booleans as numeric values.

### Model accounting · 模型成本对账

Use a separate backend client with a dedicated accounting session. The host must explicitly mount [POST /v1/model-costs](model-costs.openapi.json). Amounts are integer millionths of CNY. The Go and Python clients never retry a settlement automatically.

| Operation | Go `Client` | Python `Client` / `AsyncDshClient` |
| --- | --- | --- |
| 查原单 | `ReadModelCostReceipt(ctx, period, ref)` | `read_model_cost_receipt(period, ref)` |
| 汇总 | `SummarizeModelCosts(ctx, period, app)` | `summarize_model_costs(period, app=app)` |
| PostgreSQL 批量导入 | `ImportModelBills(ctx, period, app, batchID, items)` | `import_model_bills(period, app, batch_id, items)` |
| 查询批次 | `ReadModelBillBatch(ctx, period, app, batchID)` | `read_model_bill_batch(period, app, batch_id)` |
| 复核金额或差异 | `ResolveModelDifference(ctx, period, app, batchID, billID, decision, note)` | `resolve_model_difference(period, app, batch_id, bill_id, decision, note)` |
| 单笔核销（旧模式） | `ReconcileModelCost(ctx, period, ref, billID, billed, providerRequestID)` | `reconcile_model_cost(period, ref, bill_id, billed, provider_request_id=provider_request_id)` |

`ref` 包含 `app`、`requestId`、`revision`、`nodeId`。省略应用筛选（Go 传 `nil`）时要求租户汇总权限。请用独立账务会话核对原记录，单笔核销响应不明先查原单，批次操作响应不明用原批次号查回。见[PostgreSQL 批量对账](postgres-model-ledger.zh-CN.md)、[成本账本](model-ledger.zh-CN.md)和[制品归档联调](artifact-registry.md)。

#### Two-person settlement · 财务双人复核

Use the same request bodies and methods with separate authenticated sessions. The maker imports and reads. A different checker reads and decides on each new settlement, including exact matches. Only the original checker may replay a decision with its original note. Both roles are barred from single-bill settlement.

1. 制单人 `maker` 仅可导入和查询。每行的供方请求号及微元金额须与[可信供方明细](supplier-statement.zh-CN.md)一致。缺凭证、漏传请求号或提交内容与凭证不符，整批返回 HTTP 422 `INSUFFICIENT_EVIDENCE`。若提交与凭证一致，但原单的模型、用量或请求号不符，仅对应行返回 `conflict` 和 `PROVIDER_MISMATCH`。
2. 另一名复核人 `checker` 仅可查询和复核。金额相等的新单进入 `pending_review`，估算不同或缺失进入 `difference`。两种状态均须用 `resolve` 明确接受或拒绝。正式模式的 `matched` 表示已核销原单重放。自审、角色越权和单笔核销均返回 HTTP 403 `DENIED`。仅原复核人可按原决定和备注重放，更换复核人、改变决定或备注返回 HTTP 409 `REVISION_CONFLICT`。
3. 正式批次返回 `importedBy`、`pendingReview`、`supplier`、`account`、`currency`（`CNY`）和原文件摘要 `statementSha256`。每行必须有 `providerRequestId` 和 `reviewedBy`。已接受或拒绝的行须显示与制单人不同的复核人，其他行的复核人为 null。身份、角色和凭证来源均由宿主确定，客户端不得写入请求体。

Go 字段依次为 `ImportedBy`、`PendingReview`、`Supplier`、`Account`、`Currency`、`StatementSHA256`，明细复核人为 `ReviewedBy`。Python 同步和异步客户端使用原 JSON 字段名。旧批次省略上述审计字段，待复核数按零计，仍可自动匹配等额账单。两种模式的批次金额均只统计 `matched` 和 `accepted`，跨批合计请用 `summary`。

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
- SSE starts with `status`, can carry `heartbeat` and `progress`, then ends in `response` or `error`. Clients hide heartbeats and project public fields. They check EOF and any preview against the completed text before emitting citations, usage and `run.finish` or delivering `approval.required`. Treat previews as provisional. Discard them on `run.error`. For non-composed clients (`run`, `chat`, `team`, `search`, `ask`, `sync`), Go and Python now apply the same strict SSE validation as the browser/JS parser: `status` with `{"status":"processing"}` first, `{}` heartbeats only, exactly one terminal `response` (or `error` after processing), comments/blank lines only after `response` until clean EOF, `INVALID_RESPONSE` for extra frames, stray fields, duplicate `event`/`data` fields, data without an event, wrong first status, heartbeat with fields or an unterminated tail, `INCOMPLETE_STREAM` before a terminal frame, immediate terminal `error` resolution without draining the tail, and `progress` for composed apps only; abort, timeout, size-limit and privacy behaviour are unchanged. Go and Python previously returned on the first `response` frame. Do not retry an interrupted write or fall back to another operation. Check the original receipt first.
- The browser stream reports failures through `run.error`. Go and Python also return an error or raise `ClientError`, even for HTTP 200. Context cancellation in Go and task cancellation in Python retain native semantics. Keep callbacks short and treat their arguments as read-only. The default response limit is 4 MiB. Go uses a 90-second HTTP timeout, Python defaults to 65 seconds, and the browser allows 90 seconds between reads. Transport-specific error codes can differ.

## Other entry points

| Capability | Node.js host | Go | Python |
| --- | --- | --- | --- |
| Six [original operations](openapi.json) | `run`, `chat`, `team`, `search`, `ask`, `sync` on the configured gateway | `Run`, `Chat`, `Team`, `Search`, `Ask`, `Sync` | `Client` and `AsyncDshClient` expose all six |
| [Partial sync receipts](sync.md#conflict-receipts) | Opt in with `reportPartial` | `SyncRequest.ReportPartial`, `APIError.Completed` | `report_partial=True`, `SyncConflictError.completed` |
| [Probes and tracing](observability.md) | Optional health, readiness and metrics routes, `X-Request-Id` | `Healthz`, `Readyz`, `Metrics`, `WithRequestID` | `healthz`, `readyz`, `metrics`, `request_id` |
| Local orchestration | `createAgent`, `dag`, `durableWorkflow` | `NewAgent` (`RunStream`, `AgentMiddleware`, `FailoverModel`), `Workflow`, `Parallel`, `NewDurableWorkflow` | `create_agent`, `Workflow`, `AsyncWorkflow`, `durable_workflow` |
| In-process enterprise SDK (Go `v0.5.0`) | Host runtime (`createApp`, `unifiedKnowledge`, `inMemoryMcp`, masking) | `RunStream` / `StreamingModel` / `RunState`, `AgentMiddleware` & `NewToolAllowlistMiddleware`, `NewFailoverModel` (circuit breaker), `ToolApproval` + `ValidateWriteTools` + `ResumeApproval` (SoD + cross-run idempotency), `NewSQLCheckpointStore`, `NewUnifiedKnowledge` / `NewScopedKnowledge` + `Passage.Metadata`, `InMemoryMCPServer` / `MCPServerToTools`, `FieldMaskingPolicy` / `PolicyFingerprint` | Standard-library tools, knowledge and durable workflows |

The original six operations keep their existing response types and progress callbacks. Their listeners do not automatically mount `/v1/app`. The composed listener does not implicitly enable sync, probes or other gateway routes. Go (`v0.5.0`) and Python also have standard-library in-process tools, knowledge and durable workflows — with Go `v0.5.0` adding native streaming agents, middleware, failover with circuit breaking, tool-level HITL approval & cross-run idempotency, `database/sql` checkpoints, federated/scoped knowledge with metadata, in-process MCP, and field masking / policy fingerprints. Those APIs are independent of the Node.js composed host. Local DSH bridges require a DSH subprocess.

## 中文说明

**版本选择**。上方组合应用示例中，主包、[独立客户端](light-client.md)和 Python 源码使用 v0.7.0，Go 使用模块标签 v0.4.0，Python 从源码安装。各语言发布状态见[分发记录](distribution.md#中文说明)。原有六项网关操作继续使用既有方法、结果和进度回调。组合入口仍使用 `POST /v1/app`。

使用 `0.12.0` 时，客户端与网关须使用同一发布版本（或同一提交）。Go 指向本地模块目录，Python 从源码安装，浏览器从本地 TGZ 或 npm 安装。[Go](../clients/go/README.md#中文说明) · [Python](../clients/python/README.md#中文说明) · [浏览器](../clients/browser/README.md)

**办公智能体**。v0.7.0 服务端在 [office 预设](business.md)中提供八个查询和七个审批写操作。TypeScript、Go 和 Python 客户端沿用 `POST /v1/app` 访问六个业务场景。网关持有业务凭据、校验权限，并由另一位获权用户审批。

**会话扩展**。在 v0.7.0 的预设应用中启用 `conversations` 后，TypeScript 客户端可以经 [POST /v1/conversations](conversations.openapi.json) 处理追问、恢复会话并读取审批回执。见[完整退款示例](refund.md)。上述版本的 Go 与 Python 使用 `/v1/app` 处理组合应用单轮请求。

**多语言动态表单与卡片**。Go 和 Python 的新增接口仅面向 `main` 源码构建。使用同一源码版本的客户端和网关，并在服务端启用 `conversations`。上方列出 [TypeScript、Go 和 Python 同步及异步的六项调用与卡片开关](#conversations-and-cards)。Go 的 `WithCards()` 返回已启用卡片的客户端副本。宿主进程内的接线见[宿主模型运行时](host-runtime.md#中文说明)。

- 发送前保存 `turnId`。写入超时或断线后，先用同一获权身份回读原轮次，禁止自动重试。日志中避免记录会话令牌、表单答案和私有文件引用。
- 先升级网关。会话契约 1.1 在 `read` 中增加可选的 `turnId`。指定后只返回目标轮次，仍会复核身份、资源和卡片权限。涉及记忆或历史知识证据时保留整段历史的复验。未查到时 TypeScript、Go、Python 分别返回 `null`、`nil`、`None`，此时原写入结果仍待核实。客户端拒绝错轮和多轮回包，不自动改查全量历史。
- 发送、答表和取消的成功快照必须含目标轮次，发送时还须匹配输入原文。遇到 `INVALID_RESPONSE` 先核对原单，审批人仍只收到空快照。
- 仅对当前 `waiting_input` 的 `turn.question.id` 提交答案。同一问题最近一次已接收的答案原样重放只回读进度，改值或使用过期问题可能返回 409。Go 可用 `question.ValidateAnswers(answers)`，Python 可用 `validate_conversation_answers(question, answers)` 做本地预校验，网关仍会校验。选择题传选项值，多选传字符串数组，勾选确认传字符串 `'true'`，未勾选的可选确认字段省略。文件先单独上传，答案只提交最长 256 个 UTF-16 代码单元的不透明引用，宿主在使用前重新校验访问权限。
- 表单确认仅记录用户输入。取消仅作用于可停止的工作，已提交的业务操作需走原业务流程。
- 卡片开关在 `/v1/app` 和 `/v1/conversations` 请求中发送 `X-DSH-App-Cards: 1`。工具结果卡片须有同轮真实工具回执，并通过服务端字段筛选和展示授权。受保护的会话需配置 `conversations.authorize`，校验会话和每轮涉及的资源。恢复历史时还会重新检查 `cards.*.authorize`。`prepare` 随表单提供的卡片仅用于展示。

**会话审批、回执与计量**。轮次可带 `approval`、`receipt` 和 `metering`。兼容省略这些字段的旧快照。对响应中的已知字段显式校验，各层对象只保留允许公开的字段，按 JSON 中确切的 camelCase 键名读取。缺失字段省略。这些对象中只有 `metering.usage.cacheReadTokens` 可为 `null`。

- 有 `approval` 时必须有原审批 `runId`，轮次状态和审批字段须符合上方对照表。独立且获权的审批人用自己的会话和原 `thread`、`turnId` 调用 `review`，`owner` 填申请人的用户 ID。`pending` 可 `approve` 或 `reject`。审批成功响应的 `turns` 为空数组。申请人用 `read` 查看获权状态及已有元数据，此操作不会触发执行或下游核单。[状态对照表](#approval-receipts-and-metering)
- `approved` 表示审批已记录、执行权尚未领取。原审批人可显式使用 `decision=reconcile` 或原 `approve` 安全续跑。执行权已领取后，`reconcile` 只核对原下游回执。
- 仅当 `approval.status` 为 `completed` 或 `failed_final` 时必须带 `receipt`，两者的 `status` 须一致。成功回执可带 `reference`、`digest` 和 `target`，最终失败回执可带 `code`。这些可选值均为非空白字符串，最多 1,024 个 UTF-16 代码单元。
- `metering` 独立于审批，失败轮次也可带计量信息。`requestId` 和 `model` 必填，均为非空白字符串，最多 128 个 UTF-16 代码单元。可选 `usage` 包含 `inputTokens`、`outputTokens`、`totalTokens` 和 `cacheReadTokens`。`totalTokens` 必须等于输入与输出之和，`cacheReadTokens` 为数值时不得超过 `inputTokens`。可选 `budget` 包含 `status`（`held`、`estimated` 或 `billed`）和 `amount`，金额单位为百万分之一元人民币。确定未发送的请求记为 `billed`，金额为 `0`。数值均须为 0 至 9,007,199,254,740,991 的整数，布尔值不能充当数值。

**审批收件箱**。服务端已有 `POST /v1/inbox`，需在 office 应用中启用 `inbox`。TypeScript 在 app 模式下使用 `client.inbox`，对照表列出 Go 和 Python 在 `main` 源码中新增方法的目标接口。调用时使用原审批单的 `runId`，任务的 `taskId` 用于 `/v1/tasks`。即使 `items` 为空，只要还有 `cursor`，就用相同筛选条件继续翻页。见[三语言方法对照](#approval-inbox)、[使用说明](inbox.md)和 [OpenAPI 契约](inbox.openapi.json)。

**收件箱版本校验**。升级服务端后，审批、转交和撤回可将用户看到的单据 `revision` 原样作为 JSON 顶层 `expectedRevision` 发送，以绑定该快照。两者均为最长 128 个 UTF-16 代码单元的不透明非空白字符串。客户端默认省略该字段，旧服务端未返回 `revision` 时沿用原调用。收到 HTTP 409 `REVISION_CONFLICT` 后先按原 `runId` 查单，再由用户重新确认。冲突或失败后禁止去掉版本重发。

**收件箱恢复**。冲突、超时或写入中断后，先按原 `runId` 查单。`running` 且 `canResume: true` 表示最终审批已记录、业务写入尚未发起，最后一位审批人可明确确认后用 `approve` 继续原单。普通 `running` 表示执行已被领用，原调用结束后由最后一位审批人用 `reconcile` 只读查询下游回执。禁止自动重发写入。

**长任务**。用 `main` 的同一个提交构建客户端和网关，并在网关显式挂载 `POST /v1/tasks`。提交前保存 `taskId`，断线或超时后以同一身份用原 ID 查状态，客户端不会自动重发。Go 和 Python 的状态方法每次读取一次，持续观察使用 TypeScript 的 `watch`。见[调用对照](#background-tasks)和[长任务指南](task-client.md)。

**本机体验**。按[上方命令](#verify-a-checkout)启动服务，另开终端选择 Go、Python 同步或 Python 异步示例。每次仅发送一次请求，默认显示事件，加 `--json` 直接获取结果。示例使用本机回环服务和脚本模型，预期得到七天退货政策。审批、工具和引用需要另行配置。

**协议版本**。组合应用的 [OpenAPI 文件](composed.openapi.json) 用 `info.x-dsh-contract-version` 独立标记 HTTP 契约版本，`x-sse-events` 列出 SSE 各帧的数据结构。当前服务端回传 `X-DSH-App-Version: 1`。旧客户端无需发送该头。指定其他主版本会在运行前收到 HTTP 400 和 `INVALID_INPUT`。较早的服务端可能忽略此头，升级时应先核对服务端。

**流协议（SSE）**。非组合调用（`run`、`chat`、`team`、`search`、`ask`、`sync`）的 Go/Python 客户端现在采用与浏览器/JS 一致的严格校验：首个事件必须是 `status` 且内容为 `{"status":"processing"}`；`heartbeat` 负载必须为 `{}`；只允许一个终态 `response`（或处理后的 `error`）；`response` 后只允许注释或空行直到干净 EOF；额外帧、未知/多余字段、重复 `event`/`data`、无事件数据、错误的首个 `status`、带字段的心跳或未终止尾行返回 `INVALID_RESPONSE`；终态前 EOF 返回 `INCOMPLETE_STREAM`；终态 `error` 立即按其允许的错误码返回，不再读取尾部；`progress` 仅用于组合应用；取消、超时、大小限制与隐私行为不变。Go/Python 旧实现收到首个 `response` 即返回。

**兼容原则**。保留现有请求字段、返回状态和事件语义。新增能力由调用方显式选择。需要新增必填字段、变更原字段含义或引入旧客户端无法解析的帧时，应使用新路径或协商版本，并在迁移期保留原路由。升级前先核对服务端挂载方式。原有六项接口与组合应用分别挂载，客户端不会自动切换路由或重发请求。

**调用范围**。服务端省略 `mode` 创建[组合应用](composed-app.md)。调用方传入业务会话和非空 `input`。启用记忆时必须传 `thread`，长度上限为 256 个 UTF-16 代码单元。仅启用知识检索时可指定 `query`。模型、工具、结构化生成和审批恢复由可信宿主管理。Go（`v0.5.0`）和 Python 的进程内 Agent、知识和持久化工作流可独立使用；Go `v0.5.0` 在进程内额外提供原生流式 `RunStream` / `StreamingModel` / `RunState`、`AgentMiddleware` 与工具白名单、`NewFailoverModel` 多模型故障转移与熔断、工具级 `ToolApproval` + `ValidateWriteTools` + `ResumeApproval`（职责分离与跨运行幂等）、基于 `database/sql` 的 `NewSQLCheckpointStore`、`NewUnifiedKnowledge` / `NewScopedKnowledge` 与 `Passage.Metadata`、`InMemoryMCPServer` / `MCPServerToTools`，以及 `FieldMaskingPolicy` / `PolicyFingerprint`（零外部依赖）。调用组合应用仍需可访问对应的 HTTP 服务。

**终态处理**。Go 用 `result.Status`，Python 用 `result["status"]` 区分结果。`completed` 可读取正文、引用、工具回执和用量，`pending_approval` 只交付申请单号及审批提示。将 `runId` 带到[宿主审批流程](tool-approval.md)。传回调时接收[应用事件](runtime-events.md)，异步回调按顺序等待。收到 `run.finish` 后用最终正文替换预览。收到 `approval.required` 后本轮已结束。HTTP 200 后仍可能收到 `run.error`，Go 调用方还须检查返回的错误，Python 调用方须处理 `ClientError`。失败时丢弃预览，写入结果未知时先查原单。
