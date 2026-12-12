# Go client

[中文说明](#中文说明) · [Gateway contract](../../docs/http.md) · [Runnable example](examples/support/main.go)

Go 1.22 or later. This client uses only the Go standard library. The Node.js gateway runs DSH, tools and tenant policies.

## Try all five routes

From the repository root, install the server dependencies with `npm ci --ignore-scripts --no-audit --no-fund` and run `npm run serve`. In a second terminal at the repository root, run the following.

```sh
cd clients/go
go test ./...
go run ./examples/support
```

The example uses `DSH_APP_URL` (default `http://127.0.0.1:8787`) and `DSH_APP_SESSION` (default `demo-session` only for loopback). It checks the demo's order lookup, policy search, cited answer, team delegation, two chat turns over SSE and a missing-evidence error. Use the supplied demo service and synthetic data.

## Use in an existing Go module

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@main
```

Pin a reviewed commit for deployment. Pass a raw session handle issued by the host application. Keep model credentials on the gateway.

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

Each call returns a result and an error. Append a single callback to request SSE. It receives only `processing` and `heartbeat` and should return promptly. Read the final return value for the answer. A stream error can have HTTP status 200. A missing terminal event returns `INCOMPLETE_STREAM`. Check downstream state before resubmitting an interrupted action.

The client accepts HTTPS or loopback HTTP. The public `demo-session` is restricted to loopback, including over HTTPS. It refuses redirects, caps responses at 4 MiB and sets a 90-second timeout per request. Use the context for earlier cancellation. The client does not retry. Missing token counts are represented by nil pointers.

## 中文说明

适用 Go 1.22 及以上版本，仅依赖标准库。Go 应用调用网关，DSH、模型凭据、工具和租户授权由 Node.js 服务管理。

在仓库根目录执行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `npm run serve`。另开一个终端进入 `clients/go`，执行 `go test ./...` 和 `go run ./examples/support`。示例默认连接 `http://127.0.0.1:8787`，仅在本机回环地址使用默认凭据 `demo-session`。可通过 `DSH_APP_URL` 和 `DSH_APP_SESSION` 覆盖。示例会检查订单工具、检索、引用、团队委派、两轮对话和缺少证据时的错误。

接入自己的 Go 项目时，按上方命令引入模块。用 `dshapp.New` 传入网关地址和原始会话令牌，省略 `Bearer` 前缀。五个方法都接受上下文，末尾可选一个回调启用 SSE。回调仅收到 `processing` 和 `heartbeat`，最终结果由方法返回。事件流即使返回 HTTP 200，仍需检查 `error`。如连接提前中断，先核对实际业务状态。

客户端只接受 HTTPS 或本机回环 HTTP，拒绝重定向。公开凭据 `demo-session` 仅限本机回环地址，即使远程服务启用 HTTPS 也不可使用。单次请求默认超时 90 秒，响应上限 4 MiB，不自动重试。可用 `context` 提前取消。
