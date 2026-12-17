# DSH App SDK for Java and Spring Boot

[中文说明](#中文说明) · [Client compatibility](../../docs/client-compatibility.md) · [HTTP contract](../../docs/http.md) · [Spring Boot example](examples/support/src/main/java/example/SupportApplication.java)

[DSH App SDK](../../README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. A Spring Boot expense service can ask an agent to summarize a claim for a reviewer. The host exposes your expense API as an authorized tool and loads a [reviewed DSH calculator plugin](../../docs/plugin-catalog.md) to total the line items.

The Java 17 client uses the JDK HTTP client and Jackson for synchronous JSON calls, incremental SSE progress streams, partial sync conflict receipts, operational probes (`/healthz`, `/readyz`, `/metrics`), `X-Request-Id` propagation, and typed local workflows (`DshWorkflow`). The optional Spring Boot starter registers a shared `DshGateway` connection pool. Each caller supplies their own application session. The Node.js gateway runs DSH and controls model credentials, tenant selection, tools, plugins and document access.

## Run a support request

Use JDK 17 and Maven 3.9. From the repository root, install the two modules in your local Maven repository. These preview artifacts are available from source. The sample uses a scripted model with real DSH tools and synthetic orders.

```sh
mvn -f clients/java/pom.xml install
npm ci --ignore-scripts --no-audit --no-fund
npm run serve -- --plugins --editing
```

Run the [standalone consumer](examples/support/pom.xml) in a second terminal at the repository root.

```sh
DSH_DEMO_EDIT=true mvn -f clients/java/examples/support/pom.xml compile exec:java
```

The Spring Boot application checks an order lookup, a cited 7-day policy, team delegation and two chat turns. With `DSH_DEMO_EDIT=true` it also previews, creates, queries and removes a sample document as a separate editor. Omit that variable and `--editing` for a read-only demo. Set `DSH_APP_URL` if the demo uses a different loopback port. Both public demo sessions are restricted to loopback.

## Add the starter to a service

After the local installation, add this dependency to your own project. The sample is tested with Spring Boot 4.2.0.

```xml
<dependency>
  <groupId>io.github.yuhangwu97</groupId>
  <artifactId>dsh-app-spring-boot-starter</artifactId>
  <version>0.1.0-dev.11</version>
</dependency>
```

Set the gateway base URL in `application.properties`. Leave off the `/v1` suffix. The starter backs off if you define your own `DshGateway` bean. Without the URL property the starter does not create a gateway.

```properties
dsh.gateway.base-url=http://127.0.0.1:8787
dsh.gateway.timeout=90s
# Optional Bearer token for GET /metrics:
# dsh.gateway.metrics-token=your-metrics-token
```

Inject the gateway and bind each call to a raw session token issued by your application. Only share a session-bound client across calls for that same identity.

```java
import io.github.yuhangwu97.dshapp.DshClient;
import io.github.yuhangwu97.dshapp.DshGateway;
import org.springframework.stereotype.Service;

@Service
public record ReturnsService(DshGateway gateway) {
    public DshClient.Answer policy(String sessionToken) {
        return gateway.session(sessionToken).ask("returns", "How long can I return an order?");
    }
}
```

## Plain Java

For applications without Spring, change the artifact ID to `dsh-app-client`. Create the gateway once per trusted endpoint. Pass a session without the `Bearer ` prefix.

```java
var gateway = new DshGateway("http://127.0.0.1:8787");
var client = gateway.session("demo-session").withRequestId("trace-42");
var answer = client.ask("returns", "How long can I return an order?", event -> {
    if (event.isStatus()) System.out.println("status=" + event.status());
});
var source = answer.citations().get(0);
```

| Method | Result |
| --- | --- |
| `run`, `chat`, `team` (optional `EventListener`) | `RunResult` including receipts, model call count and nullable usage |
| `search(query, limit[, listener])` | `List<Passage>` with ID, revision and text, limit 1–50 |
| `ask(query, question[, listener])` | `Answer` with at least one citation |
| `sync(changes, dryRun[, listener])` / `sync(SyncRequest[, listener])` | `SyncReport` with per-document statuses and revisions |
| `healthz()`, `readyz()`, `metrics([bearerToken])` | `boolean` liveness/readiness probes (`200`/`503`) and Prometheus exposition text |

## Write knowledge and partial conflict receipts

Use an authorized editor session. Call `sync` with `true` to preview, or pass `DshClient.SyncRequest.withPartialReceipts(batch, false)` so a mid-batch HTTP 409 `REVISION_CONFLICT` populates `DshException.completed()` with the validated prefix of committed documents.

```java
var editor = gateway.session("demo-editor");
var batch = List.of(
        DshClient.Change.create("store-hours", "Open 9am to 5pm."),
        DshClient.Change.update("returns", "Updated policy", "stale-rev"));
try {
    editor.sync(DshClient.SyncRequest.withPartialReceipts(batch, false));
} catch (DshException e) {
    if ("REVISION_CONFLICT".equals(e.code())) {
        List<DshClient.SyncResult> alreadyCommitted = e.completed();
        // Reconcile committed documents before retrying the remaining items.
    }
}
```

## Typed local workflows

Compose reusable, immutable pipelines with sequential steps, conditional branches, and bounded parallel fan-out (with fail-fast sibling cancellation on first error):

```java
var workflow = DshWorkflow.<String>create()
        .parallel(Map.of(
                "order", id -> client.run("Check order " + id),
                "policy", id -> client.ask("returns", "Policy for " + id)
        ), 2)
        .branch(
                results -> ((DshClient.RunResult) results.get("order")).receipts().contains("lookup_order"),
                results -> "verified:" + ((DshClient.Answer) results.get("policy")).answer(),
                results -> "unverified"
        );
String summary = workflow.run("A41");
```

## Operational limits

All six gateway routes support both JSON and incremental SSE (`Accept: text/event-stream` via `DshClient.EventListener`). Terminal SSE `error` events throw `DshException` with `status() == 200` and the gateway's allowlisted error code. The client uses HTTPS except on `localhost`, `127.0.0.1` or `[::1]`. It refuses redirects and caps each response or stream at 4 MiB. The default client timeout is 90 seconds (allowed range: 1 ms to 24 hours).

Handle local input errors as `IllegalArgumentException`. Inspect `DshException.status()`, `code()`, `requestId()`, and `completed()` for gateway and transport errors. A status of zero means no usable response was available. Error messages omit request bodies, tokens and raw responses. Run `mvn -f clients/java/pom.xml verify` to test the client and starter without starting a DSH server.

## 中文说明

[DSH App SDK](../../README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Java 17 客户端支持六条网关路由的同步 JSON 与增量 SSE 进度流（`GatewayEvent` / `DshClient.EventListener`）、批量写入冲突部分回执（`SyncRequest.withPartialReceipts` + `DshException.completed()`）、运维探针（`healthz` / `readyz` / `metrics`）、`X-Request-Id` 透传与错误关联，以及带分支和有界并发快速失败取消的本地强类型工作流（`DshWorkflow`）。Spring Boot Starter 已在 4.2.0 下验证。

1. 在仓库根目录执行 `mvn -f clients/java/pom.xml install`，把两个模块装到本机 Maven 仓库。
2. 安装 Node.js 依赖并运行 `npm run serve -- --plugins --editing`。
3. 新开终端，在仓库根目录执行 `DSH_DEMO_EDIT=true mvn -f clients/java/examples/support/pom.xml compile exec:java`。只读演示可省略 `--editing` 和 `DSH_DEMO_EDIT`。

**业务接入**　在 `application.properties` 配置 `dsh.gateway.base-url`（及可选 `dsh.gateway.timeout`、`dsh.gateway.metrics-token`）后自动注册 `DshGateway`，已有同类型 Bean 时自动退让。每个请求调用 `gateway.session(token)` 绑定当前应用会话，可选 `.withRequestId(id)` 透传链路 ID；不要把单个用户的客户端作为全局 Bean。

**流式进度、写入回执与工作流**　六条路由均提供接收 `DshClient.EventListener` 的重载，自动发送 `Accept: text/event-stream` 并增量回调 `status` 与 `heartbeat` 事件；流中 `error` 事件会抛出 `status() == 200` 的 `DshException`。知识写入使用 `SyncRequest.withPartialReceipts(changes, false)` 可在 HTTP 409 `REVISION_CONFLICT` 时从 `DshException.completed()` 获取已提交前缀回执。使用 `DshWorkflow` 的 `.step(...)`、`.branch(...)`、`.parallel(tasks, concurrency)` 可编排本地强类型工作流，并在首个错误时立即取消同组并发任务。

**运行边界**　远程连接要求 HTTPS，仅允许本地回环地址使用 HTTP。客户端拒绝重定向，响应或 SSE 流上限 4 MiB，默认超时 90 秒。通过 `DshException.status()`、`code()`、`requestId()` 与 `completed()` 处理错误。仅运行本机回归时执行 `mvn -f clients/java/pom.xml verify`。
