# Go client

[中文说明](#中文说明) · [Gateway contract](../../docs/http.md) · [Runnable example](examples/support/main.go)

[DSH App SDK](../../README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. A Go returns service can ask an agent how many days a customer has left to return an order. The host exposes your delivery API as an authorized tool and loads a [reviewed DSH calculator plugin](../../docs/plugin-catalog.md) to do the arithmetic.

The Go 1.22+ client uses only the standard library. Compose steps locally and call the Node.js gateway over HTTP with JSON responses or SSE progress. The gateway runs DSH, holds model credentials and enforces tenant and tool permissions.

## Try the support demo

From the repository root, install the server dependencies with `npm ci --ignore-scripts --no-audit --no-fund` and run `npm run serve`. In a second terminal at the repository root, run the following.

```sh
cd clients/go
go test ./...
go run ./examples/support
```

The example uses `DSH_APP_URL` (default `http://127.0.0.1:8787`) and `DSH_APP_SESSION` (default `demo-session` only for loopback). It checks the demo's order lookup, policy search, cited answer, team delegation, two chat turns over SSE and a missing-evidence error. Use the supplied demo service and synthetic data.

## Use in an existing Go module

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.1.0-dev.11
```

The module tag in the repository is `clients/go/v0.1.0-dev.11`. Pass a raw session handle issued by the host application. Keep model credentials on the gateway.

```go
package main

import (
    "context"
    "errors"
    "fmt"
    "log"
    "os"

    "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
    client, err := dshapp.New(os.Getenv("DSH_APP_URL"), os.Getenv("DSH_APP_SESSION"))
    if err != nil {
        log.Fatal(err)
    }
    reply, err := client.Ask(context.Background(), "returns", "How long?", func(status string) {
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
| `client.Run(ctx, input)` | `RunResult` |
| `client.Chat(ctx, thread, input)` | `RunResult` |
| `client.Team(ctx, input)` | `RunResult` |
| `client.Search(ctx, query, limit)` | `[]Passage`, with `0` selecting the gateway's default limit |
| `client.Ask(ctx, query, question)` | `Answer` with citations |
| `client.Sync(ctx, request)` | `SyncReport` with counts and one result per document |
| `client.Healthz(ctx)` / `client.Readyz(ctx)` | `nil` on 200, `*APIError` `UNHEALTHY` / `NOT_READY` on 503 |
| `client.Metrics(ctx, token)` | Prometheus text. Pass `""` for an open endpoint. |

Each call returns a result and an error. Append a single callback to request SSE. It receives only `processing` and `heartbeat` and should return promptly. Read the final return value for the answer. A stream error can have HTTP status 200. A missing terminal event returns `INCOMPLETE_STREAM`. Check downstream state before resubmitting an interrupted action.

The client accepts HTTPS or loopback HTTP. The public `demo-session` and `demo-editor` are restricted to loopback, including over HTTPS. It refuses redirects, caps responses at 4 MiB and sets a 90-second timeout per request. Use the context for earlier cancellation. The client does not retry. Missing token counts are represented by nil pointers.

## Publish knowledge from a local workflow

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

## Parallel reads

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

## Operations and request IDs

The gateway enables `/healthz`, `/readyz` and `/metrics` only when configured. Use `dshapp.WithRequestID(ctx, id)` to send `X-Request-Id`. IDs must match `^[a-zA-Z0-9._:/-]{1,128}$`. Otherwise the call fails locally with `INVALID_INPUT`. The gateway echoes the ID or generates a UUID. Read it from `APIError.RequestID`, from `client.LastRequestID()` or, for concurrent calls on one client, with `dshapp.WithResponseRequestID(ctx, &id)`.

```go
var id string
ctx = dshapp.WithResponseRequestID(dshapp.WithRequestID(ctx, "order-A41"), &id)
if err := client.Readyz(ctx); err != nil { log.Print(id, err) }
text, err := client.Metrics(ctx, os.Getenv("DSH_METRICS_TOKEN"))
```

## 中文说明

[DSH App SDK](../../README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Go 售后服务可以让 Agent 核算订单还剩几天可退。宿主将现有物流 API 封装为需授权的工具，供 Agent 查询签收时间，再用[经宿主审核的 DSH 计算器插件](../../docs/plugin-catalog.md#项目接入)计算剩余天数。

Go 1.22 及以上版本可用，仅依赖标准库。工作流在 Go 进程内编排，通过 HTTP 调用 Node.js 网关，可直接接收 JSON 结果或通过 SSE 获取进度。网关运行 DSH，保管模型凭据并校验租户和工具权限。

在仓库根目录执行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `npm run serve`。另开一个终端进入 `clients/go`，执行 `go test ./...` 和 `go run ./examples/support`。示例默认连接 `http://127.0.0.1:8787`，仅在本机回环地址使用默认凭据 `demo-session`。可通过 `DSH_APP_URL` 和 `DSH_APP_SESSION` 覆盖。示例会检查订单工具、检索、引用、团队委派、两轮对话和缺少证据时的错误。

接入自己的 Go 项目时，按上方命令引入指定版本。用 `dshapp.New` 传入网关地址和原始会话令牌，省略 `Bearer` 前缀。六个方法都接受上下文，末尾可选一个回调启用 SSE。回调仅收到 `processing` 和 `heartbeat`，最终结果由方法返回。事件流即使返回 HTTP 200，仍需检查 `error`。如连接提前中断，先核对实际业务状态。

客户端只接受 HTTPS 或本机回环 HTTP，拒绝重定向。公开凭据 `demo-session` 和 `demo-editor` 仅限本机回环地址。单次请求默认超时 90 秒，响应上限 4 MiB，不自动重试。可用 `context` 提前取消。

### 定义工作流并写入知识库

在仓库根目录用 `npm run serve -- --editing` 启动演示网关。另开终端进入 `clients/go`，执行 `DSH_APP_SESSION=demo-editor go run ./examples/workflow`。[示例](examples/workflow/main.go)预演并发布一篇测试文档，检索核对版本，再跑一次流程确认内容相同时跳过写入，最后按版本删除。

`client.Sync` 每批接收 1 至 100 个不同的文档 ID，租户、来源、读者和写入权限由网关决定。`DryRun: true` 只预演，不锁定版本。提交后保存 `Results[i].Revision`，修改或删除时传入 `ExpectedRevision`。删除使用 `Op: "remove"`，省略 Markdown。每篇文档单独提交，批次中断后应先核对实际写入结果。

`dshapp.NewWorkflow` 按顺序组合具名的 `Step[S]`，每步接收相同的上下文和上一步返回的状态。`When` 为假时执行 `Otherwise`，缺省时跳过该步。`flow.Run(ctx, initial)` 遇错或取消会停止。可用 `errors.As` 读取 `*dshapp.StepError` 的步骤名和底层 `*dshapp.APIError`。每次运行应提供独立的可变状态。流程在 Go 进程内执行，无自动持久化、重试或回滚。

设置 `ReportPartial: true` 后，写入期间的版本冲突返回 409 `REVISION_CONFLICT`，用 `dshapp.AsSyncConflict(err)` 读取 `Completed`（已提交的前缀，客户端会按批次校验）。`Completed` 为 nil 表示预检冲突，`changes[len(Completed)]` 为冲突的文档。

### 并发读取与运维接口

`dshapp.NewParallel(concurrency, tasks...)` 让具名 `Task[S, R]` 共享同一只读输入并发执行，`0` 表示默认 4 个。结果为 `map[string]R`。首个失败会取消其余任务的上下文、跳过排队任务、等待已启动任务结束，然后返回 `*dshapp.TaskError`。调用方取消时返回 `ctx.Err()`。`dshapp.ParallelStep` 可将并发组嵌入工作流。

`client.Healthz`、`client.Readyz` 和 `client.Metrics(ctx, token)` 对应网关的 `GET /healthz`、`/readyz`、`/metrics`（需在网关端开启）。`dshapp.WithRequestID(ctx, id)` 发送 `X-Request-Id`，非法格式在本地返回 `INVALID_INPUT`。网关回传的编号可从 `APIError.RequestID`、`client.LastRequestID()` 或 `dshapp.WithResponseRequestID(ctx, &id)` 读取。
