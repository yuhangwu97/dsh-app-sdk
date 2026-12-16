# Client compatibility · 客户端兼容性

[HTTP contract](http.md) · [Source and releases](distribution.md) · [中文说明](#中文说明)

## Choose a runtime

This matrix describes the **0.1.0-dev.11 source checkout**. The dev.10 downloads
are a separate preview. Keep client and gateway revisions in the deployment record.
The host controls tenant grants, model credentials, evidence validation and write access.

| Source | Minimum runtime | Gateway operations | Progress | Workflow execution |
| --- | --- | --- | --- | --- |
| [Node.js SDK](node-api.md) | Node.js 24.9 | Hosts all six operations and exposes direct APIs | HTTP handler emits SSE | Local DAG, agents and durable approval steps with an application-supplied store |
| [Go](../clients/go/README.md) | Go 1.22 | All six, JSON | Optional callback | Local steps and branches with context cancellation |
| [Python](../clients/python/README.md) | Python 3.10 | All six, JSON | Optional callback | Local steps and branches with cancellation between callbacks |
| [Java](../clients/java/README.md) | Java 17 | All six, synchronous JSON | No SSE | Application-owned orchestration, optional Spring Boot starter |

- The six operations are `run`, `chat`, `team`, `search`, `ask` and `sync`. Enable and
  authorize knowledge writes on the server before using `sync`. Go and Python
  callbacks receive status and heartbeat events. Check the final response or error,
  including errors sent after HTTP 200.
- The Node.js APIs and raw HTTP requests can opt into [conflict receipts](sync.md#conflict-receipts)
  using `reportPartial: true`. The Go, Python and Java sync helpers send the default
  contract. Reconcile interrupted batches before resubmitting them.
- The six routes do not expose durable approval recovery. Applications needing
  restart-safe approvals must provide a trusted service around the
  [durable workflow API](durable.md). The visual workflow exports for Go,
  Python and Java start a local Node.js process. Ordinary HTTP clients only need
  network access to the gateway.
- The npm, OpenAPI and Java project versions use `0.1.0-dev.11`. The Python
  project version is `0.1.0.dev11`. Go releases use a separate
  `clients/go/v<version>` Git tag. Source version checks do not establish tag or
  registry availability.

## Verify a checkout

Use a clean checkout and the toolchains above. Run from the repository root.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test test/client-versions.test.mjs test/openapi.test.mjs
npm run test:clients
mvn -f clients/java/pom.xml install
```

The Node tests check source metadata and HTTP examples. The client script runs the
Go and Python suites and starts a loopback gateway for their support and publishing
examples. It does not run Java. For Java, start a fresh demo gateway in one terminal.

```sh
PORT=0 node examples/server.mjs --plugins --editing
```

In a second terminal, set `DSH_APP_URL` to the printed loopback URL. Use the actual
port in place of `<port>`.

```sh
DSH_APP_URL='http://127.0.0.1:<port>' DSH_DEMO_EDIT=true mvn -f clients/java/examples/support/pom.xml compile exec:java
```

Check both Java PASS lines and the Maven exit status. Stop the demo gateway after
the run. This uses synthetic records, scripted model responses and real DSH tool
execution. It makes no hosted inference requests.

On 2026-12-16 the source Java client passed 9 tests and the starter passed 3 tests
with Maven 3.9.16 and JDK 21.0.7 targeting release 17. The Spring Boot 4.2.0
consumer passed order lookup, search, a cited answer, delegation, two chat turns,
sync preview, creation, revision lookup and removal with Node.js 24.22.3.
These results cover that runtime combination. A JDK 17 runtime requires its own check.

## 中文说明

上表对应 dev.11 源码。Node.js 托管网关，Go、Python 和 Java 均可调用六个 JSON 接口。
Go 和 Python 可接收 SSE 进度并在本地编排步骤，Java 提供同步调用及可选 Spring Boot
Starter。可视化工作流导出的三种语言入口仍需本地 Node.js。普通 HTTP 客户端只需连接网关。

写入默认关闭。需要版本冲突回执时，请用支持该选项的 Node.js 接口或直接发送
`reportPartial: true` 的 HTTP 请求。三个语言客户端当前沿用默认同步协议。遇到中断先核对
已写入的版本。跨进程审批恢复需要宿主额外提供服务端入口。

按文首命令先检查源码版本与 HTTP 示例，再运行 Go、Python 联调。Java 需单独执行 Maven
安装和示例，确认两行 PASS 后关闭演示网关。本轮以 JDK 21.0.7 编译 Java 17 目标并运行，
客户端 9 项、Starter 3 项及启用插件和知识写入的 Spring Boot 示例均通过。测试使用脚本模型，
未验证真实模型、JDK 17 运行时或正式仓库上架状态。
