# DSH App SDK for Java and Spring Boot

[中文说明](#中文说明) · [Client compatibility](../../docs/client-compatibility.md) · [HTTP contract](../../docs/http.md) · [Spring Boot example](examples/support/src/main/java/example/SupportApplication.java)

[DSH App SDK](../../README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. A Spring Boot expense service can ask an agent to summarize a claim for a reviewer. The host exposes your expense API as an authorized tool and loads a [reviewed DSH calculator plugin](../../docs/plugin-catalog.md) to total the line items.

The Java 17 client uses the JDK HTTP client and Jackson for synchronous JSON calls. The optional Spring Boot starter registers a shared `DshGateway` connection pool. Each caller supplies their own application session. The Node.js gateway runs DSH and controls model credentials, tenant selection, tools, plugins and document access.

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

For applications without Spring, change the artifact ID to `dsh-app-client`. Create the gateway once per trusted endpoint. Pass a session without the `Bearer ` prefix. The following snippets use the same imports as the service plus `java.util.List`.

```java
var gateway = new DshGateway("http://127.0.0.1:8787");
var client = gateway.session("demo-session");
var answer = client.ask("returns", "How long can I return an order?");
var source = answer.citations().get(0);
```

| Method | JSON result |
| --- | --- |
| `run(input)`, `chat(thread, input)`, `team(input)` | `RunResult` including receipts, model call count and nullable usage |
| `search(query, limit)` | `List<Passage>` with ID, revision and text, limit 1–50 |
| `ask(query, question)` | `Answer` with at least one citation |
| `sync(changes, dryRun)` | `SyncReport` with per-document statuses and revisions |

## Write knowledge

Use an authorized editor session. This example assumes the loopback gateway was started with `--editing`. Call `sync` with `true` to preview the operation. Reconcile revisions after each successful write. The server controls source, readers and tenant. Each write is atomic per document, so an interrupted batch may have applied some changes.

```java
var editor = gateway.session("demo-editor");
var batch = List.of(DshClient.Change.create("store-hours", "Open 9am to 5pm."));
var preview = editor.sync(batch, true);
if (preview.created() == 1) {
    var created = editor.sync(batch, false).results().get(0);
    var update = DshClient.Change.update(created.id(), "Open 9am to 6pm.", created.revision());
    var updated = editor.sync(List.of(update), false).results().get(0);
    editor.sync(List.of(DshClient.Change.remove(updated.id(), updated.revision())), false);
}
```

## Operational limits

Calls are synchronous JSON. SSE is outside this Java preview. The client uses HTTPS except on `localhost`, `127.0.0.1` or `[::1]`. It refuses redirects and caps each response at 4 MiB. The gateway defaults to 65,536 request bytes. The default client timeout is 90 seconds. Its allowed range is 1 ms to 24 hours.

Handle local input errors as `IllegalArgumentException`. Inspect `DshException.status()` and `code()` for gateway and transport errors. A status of zero means no usable response was available. Error messages omit request bodies, tokens and raw responses. Keep HTTP header tracing off and avoid logging business records. Check the operation state before retrying interrupted writes. Run `mvn -f clients/java/pom.xml verify` to test the client and starter without starting a DSH server.

## 中文说明

[DSH App SDK](../../README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Spring Boot 报销服务可以让 Agent 为审核人生成费用摘要。宿主将现有报销 API 封装为需授权的工具，供 Agent 查询明细，再用[经宿主审核的 DSH 计算器插件](../../docs/plugin-catalog.md#项目接入)汇总金额。

Java 17 客户端提供六个同步 HTTP JSON 接口。Spring Boot Starter 已在 4.2.0 下验证。预览版从源码安装，尚未发布到 Maven Central。Node.js 网关运行 DSH，管理模型密钥、租户、插件、业务工具和知识库权限。

1. 在仓库根目录执行 `mvn -f clients/java/pom.xml install`，把两个模块装到本机 Maven 仓库。
2. 按文首命令安装 Node.js 依赖，运行 `npm run serve -- --plugins --editing`。示例使用合成订单和脚本模型，真实执行 DSH 工具。
3. 新开终端，在仓库根目录执行 `DSH_DEMO_EDIT=true mvn -f clients/java/examples/support/pom.xml compile exec:java`。示例验证订单、7 天退货政策及引用、团队委派、连续两轮对话，并用独立编辑账号预演、新建、检索和删除文档。只读演示可省略 `--editing` 和 `DSH_DEMO_EDIT`。

**业务接入**　Spring 项目按上面的 Maven 依赖和配置示例接入。设置 `dsh.gateway.base-url` 后自动注册 `DshGateway`，已有同类型 Bean 时保留自定义配置。普通 Java 项目使用 `dsh-app-client`，每个可信网关地址只创建一次连接池。每个请求调用 `gateway.session(token)` 绑定当前应用会话，传入不带 `Bearer ` 前缀的令牌。不要把单个用户的客户端作为全局 Bean。

**知识写入**　`sync(changes, true)` 预演，`sync(changes, false)` 写入。更新和删除需传入上一版本的 `revision`，租户、来源和读者由服务端指定。一次最多 100 项，默认请求体上限为 65,536 字节。批次按单篇文档原子提交，中断后应先核对已写入的文档和版本。

**运行边界**　Java 预览版暂不支持 SSE。远程连接要求 HTTPS，仅允许本地回环地址使用 HTTP。客户端拒绝重定向，响应上限 4 MiB，默认超时 90 秒。通过 `DshException.status()` 和 `code()` 处理错误。状态为零时未获得可用响应。避免开启 HTTP 请求头跟踪或记录业务正文。仅运行本机回归时执行 `mvn -f clients/java/pom.xml verify`。
