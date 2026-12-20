# Go SDK & Client

[中文说明](#中文说明) · [In-process example](examples/inprocess/main.go) · [Gateway contract](../../docs/http.md) · [Gateway example](examples/support/main.go)

[DSH App SDK](../../README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. The Go 1.22+ module (`github.com/yuhangwu97/dsh-app-sdk/clients/go`) uses **only the Go standard library (zero external runtime dependencies)** and supports two deployment modes:

1. **In-Process Mode (Zero Node.js required)** — run host-authorized business tools (`NewTool`), native in-process agents (`NewAgent` with `DeepSeekModel`, `OpenAIModel`, or offline `ScriptedModel`), tenant/ACL Markdown knowledge & cited Q&A (`TextKnowledge`, `MarkdownKnowledge`, `AskKnowledge`), durable approval workflows with receipt reconciliation (`NewDurableWorkflow`), and an optional ephemeral loopback DSH subprocess bridge (`StartDSHBridge` / `RunWithDSHBridge`) directly inside your Go service.
2. **HTTP Gateway Mode** — connect to the Node.js gateway over HTTP (`dshapp.New`) with JSON or SSE progress, local `Workflow` / `Parallel` orchestration, batch `Sync`, and `/healthz`, `/readyz`, `/metrics` probes.

## Install v0.4.0

Install the module from the `clients/go/v0.4.0` tag in your Go project.

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0
```

| Version | Capabilities | Required services | Examples |
| --- | --- | --- | --- |
| [v0.1.0](https://github.com/yuhangwu97/dsh-app-sdk/tree/clients/go/v0.1.0/clients/go) | HTTP/SSE client, local workflow orchestration and gateway knowledge sync | Running DSH gateway for remote calls | [Support and publishing examples at the release tag](https://github.com/yuhangwu97/dsh-app-sdk/tree/clients/go/v0.1.0/clients/go/examples) |
| [v0.4.0](https://github.com/yuhangwu97/dsh-app-sdk/tree/clients/go/v0.4.0/clients/go) | Includes `RunApp`, `AskQuestion`, in-process tools, Agent, knowledge, durable workflows and the optional DSH bridge | Running gateway for HTTP calls. Scripted local agents run offline. Direct model adapters require a model endpoint. The bridge requires a local DSH subprocess. | [Gateway Q&A](examples/ask/main.go), [offline Agent](examples/inprocess/main.go) |

To try the unreleased v0.11.0 candidate, use `go mod edit -replace=github.com/yuhangwu97/dsh-app-sdk/clients/go=/path/to/dsh-app-sdk/clients/go` in your Go project, pointing to a local candidate checkout. After importing the client, run `go mod tidy`. Use a gateway built from the same revision.

## Mode 1: In-Process Agent SDK

Run the self-contained offline example from `clients/go` with no gateway, no Node.js, and no API keys:

```sh
cd clients/go
go test -race ./...
go run ./examples/inprocess
```

### Tools, Models & In-Process Agent

`NewTool` validates bounded JSON Schema parameters (scalars, enums, consts, nested objects up to depth 4, typed arrays), runs host-side `Authorize(ctx, principal, args)` and TOCTOU `CheckAccess` hooks **both before and after** `Execute`, caps output at 64 KB, and suppresses raw internal error leakage.

`NewAgent` runs a native Go tool-calling loop, supporting:
- `DeepSeekModel{APIKey, Name}` (Anthropic-compatible `/anthropic/v1/messages`, enforcing HTTPS outside loopback)
- `OpenAIModel{BaseURL, APIKey, Name, ContextWindow, MaxTokens}` (OpenAI-compatible `/chat/completions`, enforcing HTTPS + API key outside loopback)
- `ScriptedModel(steps...)` for deterministic offline tests and demos

Built-in adapters validate explicit completion reasons. For older gateways that omit this field, the existing text or tool-call behavior is preserved. Truncated, refused, filtered, null or unrecognized completions return `INVALID_OUTPUT` before the Agent accepts text or invokes tools from that turn. The public `ModelResponse` shape is unchanged.

**Direct model receipts (current source).** Set `StrictReceipts: true` on `DeepSeekModel` or `OpenAIModel` to check each response before accepting text or invoking tools. Missing `usage` returns `MISSING_RECEIPT`. A missing or unexpected `model`, invalid counts, inconsistent totals or output above the request limit return `INVALID_OUTPUT`. The expected ID defaults to the requested model. For a versioned alias, set the complete allowlist with `ResponseModels: dshapp.AllowedResponseModels("approved-model-v2")`. An explicit list always enforces ID checks.

By default, older endpoints may omit the model ID or usage. If any turn lacks usable counts, `AgentResult.Usage` is `nil`. If only a cache read count is missing, `CacheReadTokens` is `nil`. Messages input includes cache reads and writes. Chat Completions already includes cache hits in prompt tokens, including DeepSeek hits.

```go
who := dshapp.Principal{Tenant: "shop", User: "lin"}

lookupOrder, err := dshapp.NewTool(dshapp.ToolSpec{
    Name:        "lookup_order",
    Description: "Looks up delivery details for a customer's order",
    Parameters: map[string]any{
        "type":                 "object",
        "properties":           map[string]any{"orderId": map[string]any{"type": "string"}},
        "required":             []string{"orderId"},
        "additionalProperties": false,
    },
    Authorize: func(ctx context.Context, p dshapp.Principal, args map[string]any) (bool, error) {
        return p.Tenant == "shop" && p.User == "lin", nil
    },
    Execute: func(ctx context.Context, tc dshapp.ToolContext, args map[string]any) (any, error) {
        return map[string]any{"orderId": args["orderId"], "daysLeft": 12}, nil
    },
})

agent, err := dshapp.NewAgent(dshapp.AgentConfig{
    Tools:         []*dshapp.Tool{lookupOrder},
    RequiredTools: []string{"lookup_order"},
    Model:         dshapp.DeepSeekModel{APIKey: os.Getenv("DEEPSEEK_API_KEY")},
    MaxModelCalls: 6,
    CheckAccess:   checkSession,
})
res, err := agent.Run(ctx, "How many days left to return order A41?", who)
```

### In-Process Knowledge & Cited Q&A

- `NewTextKnowledge` / `NewMarkdownKnowledge`: tenant + reader ACL isolation, optimistic `expectedRevision` concurrency (`REVISION_CONFLICT`), heading-aware Markdown chunking, and Han bigram + Unicode word tokenization.
- `AskKnowledge`: prompts `Agent` for strict JSON citations, rebuilds citations from host passages, and re-verifies every passage shown to the model via `Reload` / `AssertSources` (TOCTOU protection, including a second recheck after `ValidateAnswer`).

### Durable Approval Workflows & Receipt Reconciliation

`NewDurableWorkflow` persists checkpoints via `CheckpointStore` (`NewMemoryCheckpointStore` uses thread-safe CAS), binds checkpoints to a SHA-256 `plan` digest, generates deterministic SHA-256 `IdempotencyKey` values per step, rechecks all historical approvals on `Resume` / `Status` / `Result`, and supports `ReconcileOnError` + `ReadReceipt` via `.Reconcile(...)` for uncertain side effects.

### Optional Local DSH Subprocess Bridge

When a Go application also wants to run a local DSH plugin subprocess under the same host-child isolation contract as TypeScript, use `StartDSHBridge` or `RunWithDSHBridge`. It starts an ephemeral `127.0.0.1:0` loopback server with per-run random Bearer/API tokens:
- `POST /invoke` dispatches straight back into your Go in-process `Tool.Invoke` (`Authorize` + `CheckAccess` TOCTOU).
- `POST /v1/messages` and `POST /v1/chat/completions` proxy model calls while keeping real API keys strictly inside the Go host process and enforcing the tool allowlist and `MaxModelCalls`.

---

## Mode 2: HTTP Gateway Client

### Composed applications

Connect to a host that exposes `POST /v1/app`. Pass the base URL without `/v1` and a raw session token. The original six gateway operations remain available on their own routes.

Use `client.RunApp(ctx, dshapp.AppRequest{Input: question})` for JSON. Append a single `func(event dshapp.AppEvent)` to request SSE. Check the returned error first. On success, `result.Status` selects either `completed` (read `result.Text` and `result.Citations`) or `pending_approval` (pass `result.RunID` to the host review flow).

Start [the local example server](../../examples/app-server.mjs) from the built repository root with `node examples/app-server.mjs`. From `clients/go`, run [the example](examples/composed/main.go) with `go run ./examples/composed` for SSE or add `--json` for a single JSON request. See [client compatibility](../../docs/client-compatibility.md).

For background tasks, use the Go client and gateway from the same `main` commit with `POST /v1/tasks` mounted. Save the `taskId` before `StartTask` and use `TaskStatus` with the original ID after a disconnect. The client never resends the submission automatically. TypeScript provides `watch` for polling. See the [task client guide](../../docs/task-client.en.md).

### Office approval inbox

Build the Go client and gateway from the same `main` commit and enable the [office inbox](../../docs/inbox.en.md) on the host. The five methods use JSON `POST /v1/inbox` with the authenticated user's session. Take `runID` from the original `RunApp` result with status `pending_approval`.

- Requesters use `ListInbox(ctx, dshapp.InboxFilter{View: "mine"})` and may call `WithdrawInbox(ctx, runID)` while the request is pending.
- Reviewers use the `pending` or `handled` view. An eligible reviewer can call `AssignInbox(ctx, runID, assignee)` with the target directory user or submit a confirmed decision with `ReviewInbox(ctx, runID, dshapp.InboxDecision{Decision: "approve"})`. Use `"reject"` to reject and set `Comment` if needed.

When the item the user confirmed has a nonempty `Revision`, pass it unchanged to bind the action to that version.

- Review with `ReviewInbox(ctx, item.RunID, dshapp.InboxDecision{Decision: "approve", ExpectedRevision: item.Revision})`.
- Transfer with `AssignInbox(ctx, item.RunID, assignee, item.Revision)` or withdraw with `WithdrawInbox(ctx, item.RunID, item.Revision)`.

If `Revision` is empty, use the original calls above. On HTTP `409 REVISION_CONFLICT`, call `GetInbox(ctx, item.RunID)` and have the user confirm the latest item before submitting again. Never drop the revision or retry automatically after a conflict or failure.

To keep paging, set `filter.Cursor = page.Cursor` and pass the same view and limit to `ListInbox` while the cursor is present, even on an empty page. `Limit: 0` uses the server default of 20. After a lost response, use `GetInbox(ctx, runID)` to check the original request. If execution was claimed and the original call has ended, the final reviewer can explicitly use `Decision: "reconcile"` to check the downstream receipt. Reconcile reads the receipt without resending the business write. The client sends each call once.

### Conversations, forms, and cards

Available from `main` source only. Build the client and gateway from the same commit and opt in to `conversations` on the host's preset app. Generate and save a unique `turnID` before calling `SendConversation(ctx, thread, turnID, input)`. After a disconnect or conflict, use `ReadConversationTurn(ctx, thread, turnID)` under the applicant's session. It makes one scoped read. A `nil` turn with a `nil` error means the turn was absent from that snapshot. Delivery may still be uncertain. Never automatically resend the write. [Conversation HTTP contract](../../docs/conversations.openapi.json)

Use `ReadConversation(ctx, thread)` for the full authorized thread. A scoped read rejects extra turns or a mismatched ID. Successful send, answer and cancel responses must include the requested turn, and send must echo the original input. A mismatch returns `INVALID_RESPONSE`. The [CLI](examples/conversations/main.go) command `turn THREAD TURN` prints a single turn or JSON `null`. It requires a gateway supporting scoped reads and never falls back to reading the whole thread.

Use `ListConversations(ctx)` to find recent threads visible to the current user and `CancelConversation(ctx, thread, turnID)` to request cancellation of an existing turn.

`WithCards()` returns a copy that requests the host's approved card fields. Read `result.Cards` when `RunApp` returns `completed`, or `event.Result.Cards` on an SSE `run.finish` event. Both are filtered against receipts from that run. The gateway rechecks access to conversation cards before returning them in `turn.Cards`. When cards are disabled, the client ignores them. Render fields explicitly and keep sessions, form values, and card contents out of logs.

In this example, `answers` is a `dshapp.ConversationAnswers` from the user's confirmed form, and `questionID` is the saved ID of that question.

```go
chat := client.WithCards()
turn, err := chat.ReadConversationTurn(ctx, thread, turnID)
if err != nil {
    return err
}
if turn == nil || turn.Question == nil || turn.Question.ID != questionID {
    return errors.New("refresh the conversation and ask the user to confirm the latest question")
}
if err := turn.Question.ValidateAnswers(answers); err != nil {
    return err
}
_, err = chat.AnswerConversation(ctx, thread, turn.ID, questionID, answers)
return err
```

The gateway validates the active question on submission. Omit empty optional fields, use string slices for multiple selections, and send authorized attachment references for file fields. An authorized reviewer uses a separate session and submits their confirmed `decision` with `reviewer.ReviewConversation(ctx, thread, turnID, applicantID, decision)`. A successful review returns an empty turn list. The applicant reads the original thread under their own session for the outcome.

### Try the support demo

From the repository root, install the server dependencies with `npm ci --ignore-scripts --no-audit --no-fund` and run `npm run serve`. In a second terminal at the repository root, run the following.

```sh
cd clients/go
go test ./...
go run ./examples/support
```

The example uses `DSH_APP_URL` (default `http://127.0.0.1:8787`) and `DSH_APP_SESSION` (default `demo-session` only for loopback). It checks the demo's order lookup, policy search, cited answer, team delegation, two chat turns over SSE and a missing-evidence error. Use the supplied demo service and synthetic data.

### Use in an existing Go module

Pass a gateway base URL and a raw session handle issued by the host application. The gateway manages model credentials, knowledge sources and tool access.

```go
package main

import (
    "context"
    "errors"
    "fmt"
    "log"
    "os"

    dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
    client, err := dshapp.New(os.Getenv("DSH_APP_URL"), os.Getenv("DSH_APP_SESSION"))
    if err != nil {
        log.Fatal(err)
    }
    reply, err := client.Ask(context.Background(), "returns", "How long do I have to return an order?", func(status string) {
        fmt.Println(status)
    })
    if err != nil {
        var api *dshapp.APIError
        if errors.As(err, &api) {
            log.Fatal(api.Status, " ", api.Code)
        }
        log.Fatal(err)
    }
    fmt.Println(reply.Answer, reply.Citations)
}
```

| Call | Result |
| --- | --- |
| `client.RunApp(ctx, dshapp.AppRequest{Input: question})` | `AppOutcome` with status `completed` or `pending_approval` |
| `client.Run(ctx, input)` | `RunResult` |
| `client.Chat(ctx, thread, input)` | `RunResult` |
| `client.Team(ctx, input)` | `RunResult` |
| `client.Search(ctx, query, limit)` | `[]Passage`, with `0` selecting the gateway's default limit |
| `client.Ask(ctx, query, question)` | `Answer` with citations |
| `client.AskQuestion(ctx, question)` | `Answer` with citations, using the question as the query |
| `client.Sync(ctx, request)` | `SyncReport` with counts and one result per document |
| `client.Healthz(ctx)` / `client.Readyz(ctx)` | `nil` on 200, `*APIError` `UNHEALTHY` / `NOT_READY` on 503 |
| `client.Metrics(ctx, token)` | Prometheus text. Pass `""` for an open endpoint. |

Each call returns a result and an error. Append a single callback to request SSE. For the six original operations it receives only `processing` and `heartbeat` and should return promptly. Read the final return value for the answer. A stream error can have HTTP status 200. A missing terminal event returns `INCOMPLETE_STREAM`. Check downstream state before resubmitting an interrupted action.

### Minimal knowledge Q&A

Set `DSH_APP_URL` and `DSH_APP_SESSION` for a running gateway with access to your returns policy. From `clients/go` on `v0.4.0`, run the [Q&A example](examples/ask/main.go).

```sh
go run ./examples/ask
```

`AskQuestion(ctx, question, progress...)` delegates to `Ask(ctx, question, question, progress...)`. Use `Ask(ctx, query, question)` for a distinct search query or when using v0.1.0.

The client accepts HTTPS or loopback HTTP. The public `demo-session` and `demo-editor` are restricted to loopback, including over HTTPS. It refuses redirects, caps responses at 4 MiB and sets a 90-second timeout per request. Use the context for earlier cancellation. The client does not retry. Missing token counts are represented by nil pointers.

### Publish knowledge from a local workflow

Start the demo from the repository root with `npm run serve -- --editing`. From `clients/go`, run the [publishing example](examples/workflow/main.go).

```sh
DSH_APP_SESSION=demo-editor go run ./examples/workflow
```

The example previews a synthetic note, publishes it via SSE, checks the indexed revision and repeats the workflow to verify that the write is skipped. It then removes the note by revision.

```go
changes := []dshapp.KnowledgeChange{
    {Op: "upsert", ID: "travel", Markdown: "Submit expenses within 30 days."},
}
preview, err := client.Sync(ctx, dshapp.SyncRequest{Changes: changes, DryRun: true})
if err != nil { return err }
fmt.Println(preview.Created, preview.Unchanged)
```

Send 1–100 unique document IDs per batch. To apply changes, omit `DryRun`. Save the returned `Results[i].Revision` as `ExpectedRevision` for edits and removals. Use `Op: "remove"` without Markdown for deletion. The gateway must authorize writes and supplies tenant, source and reader permissions. A dry run reserves nothing. Writes are atomic per document. Reconcile interrupted batches before resubmitting.

`dshapp.NewWorkflow` accepts named `Step[S]` values. Each step receives the same context and the previous step's state. A false `When` selects `Otherwise` or skips the step. `flow.Run(ctx, initial)` stops at the first error or cancellation. Use `errors.As` with `*dshapp.StepError` for the step name and with `*dshapp.APIError` for the gateway failure. Each run needs fresh mutable state. Steps run in your process without persistence, retries or rollback.

Set `ReportPartial: true` to learn which documents were written before a write race. A 409 `REVISION_CONFLICT` then carries the committed prefix, checked against your batch. `Completed` is nil for a preflight conflict.

```go
_, err := client.Sync(ctx, dshapp.SyncRequest{Changes: changes, ReportPartial: true})
if api, ok := dshapp.AsSyncConflict(err); ok && api.Completed != nil {
    conflicted := changes[len(api.Completed)] // reconcile from here
    _ = conflicted
}
```

### Parallel reads

`dshapp.NewParallel(concurrency, tasks...)` runs named `Task[S, R]` values on the same read-only input, at most `concurrency` at a time (`0` means 4, as in TypeScript). `Run` returns a `map[string]R`. On the first failure it cancels the context passed to active siblings, skips queued tasks, waits for started tasks and returns `*dshapp.TaskError`. Caller cancellation returns `ctx.Err()`. Use `dshapp.ParallelStep` to embed a group in a workflow.

```go
lookup, err := dshapp.NewParallel(2,
    dshapp.Task[Order, int]{Name: "stock", Run: readStock},
    dshapp.Task[Order, int]{Name: "days", Run: readShipping},
)
flow, err := dshapp.NewWorkflow(
    dshapp.ParallelStep("lookup", lookup, func(o Order, r map[string]int) (Order, error) {
        o.InStock, o.Days = o.Units <= r["stock"], r["days"]
        return o, nil
    }),
)
```

### Operations and request IDs

The gateway enables `/healthz`, `/readyz` and `/metrics` only when configured. Use `dshapp.WithRequestID(ctx, id)` to send `X-Request-Id`. IDs must match `^[a-zA-Z0-9._:/-]{1,128}$`. Otherwise the call fails locally with `INVALID_INPUT`. The gateway echoes the ID or generates a UUID. Read it from `APIError.RequestID`, from `client.LastRequestID()` or, for concurrent calls on one client, with `dshapp.WithResponseRequestID(ctx, &id)`.

```go
var id string
ctx = dshapp.WithResponseRequestID(dshapp.WithRequestID(ctx, "order-A41"), &id)
if err := client.Readyz(ctx); err != nil { log.Print(id, err) }
text, err := client.Metrics(ctx, os.Getenv("DSH_METRICS_TOKEN"))
```

---

## 中文说明

[DSH App SDK](../../README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Go 1.22+ 模块（`github.com/yuhangwu97/dsh-app-sdk/clients/go`）**仅依赖 Go 标准库（零第三方运行时依赖）**，同时支持两种接入模式：

1. **进程内原生模式（零 Node.js 依赖）**：直接在 Go 进程内运行宿主授权业务工具（`NewTool`）、原生工具调用 Agent（`NewAgent`，支持 `DeepSeekModel`、`OpenAIModel` 和离线 `ScriptedModel`）、租户/ACL 隔离的 Markdown 知识库与带引用问答（`TextKnowledge`、`MarkdownKnowledge`、`AskKnowledge`）、持久化审批与回执对账工作流（`NewDurableWorkflow`），以及可选的本机回环 DSH 子进程桥接（`StartDSHBridge` / `RunWithDSHBridge`）。
2. **HTTP 网关模式**：通过 `dshapp.New` 调用 Node.js 网关（支持 JSON / SSE 进度、`Workflow` / `Parallel` 编排、批量 `Sync` 同步及 `/healthz`、`/readyz`、`/metrics` 运维接口）。

在 Go 项目中安装模块，对应仓库标签 `clients/go/v0.4.0`。

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0
```

体验未发布的 v0.11.0 候选时，在 Go 项目中用 `go mod edit -replace` 将模块指向本地候选源码的 `clients/go`，导入客户端后执行 `go mod tidy`。网关使用同一提交构建。

### 模式一：进程内原生 Agent SDK

进程内工具、Agent、本地知识库、持久化工作流和可选 DSH 桥接适用于 `v0.4.0` 源码。离线脚本模型无需外部服务，直连模型需配置模型端点，桥接需本地 DSH 子进程。

在 `clients/go` 目录下无需启动网关或配置密钥即可直接运行离线示例：

```sh
cd clients/go
go test -race ./...
go run ./examples/inprocess
```

- **身份与业务工具（`runtime.go`、`tool.go`）**：`Principal{Tenant, User}` 与 `ValidatePrincipal`（空值或纯空白返回 `DENIED`）；`NewTool` 对参数做有界 JSON Schema 严格校验，在 `Execute` 前后双重触发 `CheckAccess`（防 TOCTOU 撤权），限制输出上限 64 KB，并彻底屏蔽内部敏感错误泄漏。
- **进程内模型与 Agent（`agent.go`）**：支持 `DeepSeekModel`（Anthropic 兼容 `/anthropic/v1/messages`）、`OpenAIModel`（非回环强制 HTTPS + API Key）与 `ScriptedModel`。`NewAgent` 原生执行工具调用循环、校验工具白名单与 `RequiredTools` 回执、限制 `MaxModelCalls`，并在返回前复核 `CheckAccess`。
- **模型完成原因**。旧网关完全省略完成原因字段时沿用原有逻辑。内置模型遇到截断、过滤、拒答、显式空值或未知的完成原因时返回 `INVALID_OUTPUT`，本轮文本与工具调用均被丢弃。Go 的 `ModelResponse` 字段不变。
- **直连模型回执（当前源码）**。在 `DeepSeekModel` 或 `OpenAIModel` 设置 `StrictReceipts: true`，每轮采纳文本或执行工具前核验回执。缺少 `usage` 返回 `MISSING_RECEIPT`。模型 ID 缺失或不符、计数无效、总量矛盾或输出超限返回 `INVALID_OUTPUT`。默认按请求模型名精确匹配。若供应商返回版本别名，可用 `ResponseModels: dshapp.AllowedResponseModels("approved-model-v2")` 指定完整允许列表，设置后始终核验 ID。
- **用量汇总**。默认兼容省略模型 ID 或用量的旧端点。任一轮缺少有效用量时，`AgentResult.Usage` 为 `nil`。仅缺缓存读取数时，`CacheReadTokens` 为 `nil`。Messages 输入计入缓存读取和创建，Chat Completions 的输入已含缓存命中，DeepSeek 命中数不重复累加。
- **可选本机 DSH 子进程桥接（`dsh_bridge.go`）**：`StartDSHBridge` / `RunWithDSHBridge` 启动临时 `127.0.0.1:0` 回环服务与随机单次令牌，`/invoke` 直接回调 Go 进程内 `Tool.Invoke`，模型代理将真实 API Key 严格保留在 Go 宿主内，与 TypeScript 保持一致的宿主-子进程隔离契约。
- **知识库与引用问答（`knowledge.go`）**：`TextKnowledge` / `MarkdownKnowledge`（租户与读者 ACL 隔离、`expectedRevision` 乐观并发、中文双字 bigram + 词项分词）；`AskKnowledge` 严格校验 JSON 引用并在返回前（及 `ValidateAnswer` 之后）通过 `Reload` / `AssertSources` 复核所有上下文段落。
- **持久化审批与回执对账（`durable.go`）**：`CheckpointStore` + 线程安全 CAS `MemoryCheckpointStore`、`NewDurableWorkflow`（`.Step` / `.Approval` / `.Start` / `.Review` / `.Resume` / `.Retry` / `.Reconcile` / `.Status` / `.Result`），支持 SHA-256 `plan` 摘要、确定性 `IdempotencyKey`、恢复时复核历史审批决策，以及 `ReconcileOnError` + `ReadReceipt` 对账。

### 模式二：HTTP 网关客户端

[组合应用示例](examples/composed/main.go)连接单独挂载的 `POST /v1/app`。调用 `client.RunApp(ctx, dshapp.AppRequest{Input: question})` 获取 JSON，末尾传入 `func(event dshapp.AppEvent)` 启用 SSE。先检查返回的错误，再按 `result.Status` 区分完成和待审批。收到 `pending_approval` 时将 `result.RunID` 交给宿主审批。详见[跨语言调用说明](../../docs/client-compatibility.md#中文说明)。

长任务使用 `main` 同一提交的 Go 客户端和网关，并挂载 `POST /v1/tasks`。调用 `StartTask` 前保存 `taskId`，断线后用原 ID 调用 `TaskStatus`，客户端不会自动重发。持续观察使用 TypeScript 的 `watch`。见[长任务指南](../../docs/task-client.md)。

会话、动态表单和业务卡片要求 Go 客户端与网关使用 `main` 的同一提交，会话需在宿主预设应用中启用 `conversations`，旧版 `v0.4.0` 不含这些新增方法。用 `ListConversations` 查看当前用户可见的近期会话，调用 `SendConversation` 前保存 `turnID`，断线后用 `ReadConversation` 回读原轮次，需要取消时调用 `CancelConversation`。遇到 `waiting_input` 时，收集用户确认的 `answers`，用 `ValidateAnswers` 校验后带当前问题 ID 调用 `AnswerConversation`。`WithCards()` 返回启用卡片的副本，`RunApp` 完成结果及 SSE `run.finish` 的 `Cards` 按本轮回执过滤，会话的 `turn.Cards` 经服务端复核，关闭时客户端忽略卡片。

在仓库根目录执行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `npm run serve`。另开一个终端进入 `clients/go`，执行 `go test ./...` 和 `go run ./examples/support`。示例默认连接 `http://127.0.0.1:8787`，仅在本机回环地址使用默认凭据 `demo-session`。可通过 `DSH_APP_URL` 和 `DSH_APP_SESSION` 覆盖。示例会检查订单工具、检索、引用、团队委派、两轮对话和缺少证据时的错误。

用 `dshapp.New` 传入不含 `/v1` 的网关地址和原始会话令牌，省略 `Bearer` 前缀。网关 POST 方法接受上下文，末尾可选一个回调启用 SSE。原有六项操作的回调仅收到 `processing` 和 `heartbeat`，最终结果由方法返回。事件流即使返回 HTTP 200，仍需检查 `error`。如连接提前中断，先核对实际业务状态。

使用 `Ask(ctx, query, question)` 获取答案和引用。也可用 `AskQuestion(ctx, question)` 直接按问题正文检索。设置 `DSH_APP_URL` 和 `DSH_APP_SESSION` 后，可在 `v0.4.0` 的 `clients/go` 运行 `go run ./examples/ask`。

客户端只接受 HTTPS 或本机回环 HTTP，拒绝重定向。公开凭据 `demo-session` 和 `demo-editor` 仅限本机回环地址。单次请求默认超时 90 秒，响应上限 4 MiB，不自动重试。可用 `context` 提前取消。

#### 定义工作流并写入知识库

在仓库根目录用 `npm run serve -- --editing` 启动演示网关。另开终端进入 `clients/go`，执行 `DSH_APP_SESSION=demo-editor go run ./examples/workflow`。[示例](examples/workflow/main.go)预演并发布一篇测试文档，检索核对版本，再跑一次流程确认内容相同时跳过写入，最后按版本删除。

`client.Sync` 每批接收 1 至 100 个不同的文档 ID，租户、来源、读者和写入权限由网关决定。`DryRun: true` 只预演，不锁定版本。提交后保存 `Results[i].Revision`，修改或删除时传入 `ExpectedRevision`。删除使用 `Op: "remove"`，省略 Markdown。每篇文档单独提交，批次中断后应先核对实际写入结果。

`dshapp.NewWorkflow` 按顺序组合具名的 `Step[S]`，每步接收相同的上下文和上一步返回的状态。`When` 为假时执行 `Otherwise`，缺省时跳过该步。`flow.Run(ctx, initial)` 遇错或取消会停止。可用 `errors.As` 读取 `*dshapp.StepError` 的步骤名和底层 `*dshapp.APIError`。每次运行应提供独立的可变状态。流程在 Go 进程内执行，无自动持久化、重试或回滚。

设置 `ReportPartial: true` 后，写入期间的版本冲突返回 409 `REVISION_CONFLICT`，用 `dshapp.AsSyncConflict(err)` 读取 `Completed`（已提交的前缀，客户端会按批次校验）。`Completed` 为 nil 表示预检冲突，`changes[len(Completed)]` 为冲突的文档。

#### 并发读取与运维接口

`dshapp.NewParallel(concurrency, tasks...)` 让具名 `Task[S, R]` 共享同一只读输入并发执行，`0` 表示默认 4 个。结果为 `map[string]R`。首个失败会取消其余任务的上下文、跳过排队任务、等待已启动任务结束，然后返回 `*dshapp.TaskError`。调用方取消时返回 `ctx.Err()`。`dshapp.ParallelStep` 可将并发组嵌入工作流。

`client.Healthz`、`client.Readyz` 和 `client.Metrics(ctx, token)` 对应网关的 `GET /healthz`、`/readyz`、`/metrics`（需在网关端开启）。`dshapp.WithRequestID(ctx, id)` 发送 `X-Request-Id`，非法格式在本地返回 `INVALID_INPUT`。网关回传的编号可从 `APIError.RequestID`、`client.LastRequestID()` 或 `dshapp.WithResponseRequestID(ctx, &id)` 读取。
