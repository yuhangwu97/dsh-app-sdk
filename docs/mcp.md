# Connect an MCP tool to a DSH agent

[中文说明](#中文说明) · [Runnable integration test](../test/mcp.test.mjs) · [Tenant gateway](tenant-gateway.md)

Use `mcpTool()` when your application already has an authenticated [MCP client](https://ts.sdk.modelcontextprotocol.io/v2/). Each registration exposes one reviewed server tool as a DSH business tool. Your application owns the transport, credentials, session lifetime and shutdown. The adapter never lists or automatically registers tools.

## Run without a model key

From the repository root after `npm ci --ignore-scripts --no-audit --no-fund`, run the test below.

```sh
npm run build
node --test test/mcp.test.mjs
```

The test connects the official TypeScript client and server 2.2.0 through `InMemoryTransport`. A scripted model asks a real DSH process to call `read_order`. Only the reviewed order state reaches the next model turn. The test also checks that the second server tool stays hidden and that the DSH receipt records the local name.

## Map an existing client

This example uses the v2 client package for its type. The application connects the client before creating the tool. Use a trusted endpoint and credentials restricted to the same tenant and operations as the host policy.

```ts
import type { Client } from '@modelcontextprotocol/client'
import { mcpTool, z, type Principal } from '@yuhangwu97/dsh-app-sdk'

export function orderLookup(
  client: Client,
  mayRead: (who: Principal, id: string) => Promise<boolean>,
) {
  return mcpTool({
    client,
    name: 'read_order',
    remoteName: 'orders.lookup',
    description: 'Read the delivery state of an order available to this customer.',
    input: z.object({ id: z.string().min(1).max(64) }),
    output: z.object({ state: z.enum(['pending', 'shipped', 'delivered']) }),
    authorize: (who, { id }) => mayRead(who, id),
    timeoutMs: 5000,
  })
}
```

Pass the result to `createAgent({ model, tools: [lookup], requiredTools: [lookup.name] })` or the tenant's `agent` configuration. Use `requiredTools` only when every successful run must obtain that receipt. An authorized tool call proves that the tool returned a validated response. Business applications must still interpret the returned state.

For the [v1 client](https://ts.sdk.modelcontextprotocol.io/), import `Client` from `@modelcontextprotocol/sdk/client/index.js` and set `clientVersion: 1` alongside `client`. The default v2 call passes the signal and timeout in the second argument. The v1 call leaves the schema argument undefined and passes options in the third position. The adapter does not probe signatures or retry a failed call.

## Choose a response format

The [MCP tools specification](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) permits a server to send a structured value and a separate human-readable rendering. Set the format when registering the tool.

| `result` | Value passed to the output schema |
| --- | --- |
| `'structured'` (default) | The `structuredContent` value. Ignores display blocks and metadata. Missing structured data fails. |
| `'json'` | JSON parsed from exactly one text block. |
| `'text'` | The unchanged string from exactly one text block. |

Both text modes reject mixed or multiple blocks, binary results and a simultaneous structured value. For a legacy server returning only text, set `result: 'text'` and a bounded schema such as `output: z.string().max(500)`. Valid text can still contain misleading instructions. Prefer a narrow schema with explicit fields and values. Only the JSON encoding of the validated output reaches DSH.

## Authorization and limits

- Keep the local name, remote name, description, client and schemas in trusted application code. Remote names accept 1–128 ASCII letters, digits, dots, underscores and hyphens. The adapter forwards only the strict input object's scalar fields. It adds no principal, bearer token or tenant field to the tool arguments.
- `authorize` must be side-effect free. The adapter checks the business grant before dispatch and again before releasing a result. The tenant gateway also supplies a session check. Direct `invoke` users must supply their own `checkAccess` if they need session revocation. A failed check can withhold a result after an external action has already happened.
- The default deadline is 10 seconds, including authorization. Cancellation propagates to the client. The adapter stops waiting even when the client ignores the signal. Reconcile writes before retrying and enforce idempotency on the server.
- The adapter limits serialized arguments, the complete decoded MCP reply and the projected output to 64,000 UTF-8 bytes each. Configure limits on the MCP transport too, since it receives the reply first.
- Denials return `DENIED`. Tool errors (`isError: true`) and client exceptions return `TOOL_FAILED`. Invalid result shapes return `INVALID_OUTPUT`. Local timeout or cancellation returns `ABORTED`. The adapter omits protocol exception messages and error content.

## Add an MCP server from the CLI

`dsh-app add mcp <url|command [args...]> [--id id] [--config file] [--tools a,b]` (new in `0.12.0`) connects to the MCP server, lists its tools and records a reviewed entry in `dsh.extensions.json` (default) with `allow: { tenants: ["local"] }`. `--tools` filters remote tool names; local tool names are derived from them. Before writing, `add mcp` rejects local tool names that collide with any existing MCP entry (across servers) with `INVALID_INPUT`, and fails closed when the existing config already has duplicate local names or duplicate IDs, leaving the file untouched. Probing happens before the config lock; the write re-reads the latest `dsh.extensions.json` under `<config>.lock` and serializes concurrent updates (about 2 seconds lock wait → `INVALID_INPUT` with a retry hint; stale locks older than 30 seconds or non-regular are cleaned), so concurrent additions preserve other entries. Global `--json`/`--markdown` flags are stripped only before a literal `--`: `dsh-app add mcp <cmd> ... -- --json` keeps `--json` in the MCP server arguments, while trailing global flags before `--` still work. In `dsh.extensions.json`, a relative MCP `cwd` resolves against the config file directory (absolute paths unchanged; programmatic `loadExtensions({ mcp })` keeps caller-provided `cwd`). MCP connections and tool calls honor `AbortSignal` (aborted operations fail with `ABORTED` and close transports; the tool timeout is unchanged); the MCP SDK is imported lazily only when an MCP extension is connected, listed or called.

```sh
npx --no-install dsh-app add mcp https://mcp.example.com/mcp --tools lookup_order --id orders
npx --no-install dsh-app add mcp npx -y @example/mcp-server --id docs
```

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({ extensions: './dsh.extensions.json', model: 'deepseek' })
```

Each entry needs `id`, exactly one of `url` (HTTPS, or loopback HTTP without credentials) or `command`/`args`, a non-empty `tools` list with `name` and `remoteName`, and an optional `allow` tenant/user policy (`tenants` defaults to `["local"]`); tool entries accept optional `description`, `result` (`structured`, `json` or `text`; default `text` in JSON) and `timeoutMs`. JSON entries cannot express host functions; for custom grants or an existing client use [`mcpTool`](#map-an-existing-client). A missing remote tool fails closed at load time. See [Load DSH extensions](app-extensions.en.md#dshextensionsjson) and [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

## 中文说明

已有 MCP 服务的应用可以复用已连接的官方客户端。每次调用 `mcpTool()` 只注册一个经宿主审核的工具。服务地址、连接凭据和连接生命周期都由宿主应用管理。适配器不会自动发现或导入其他工具。

在仓库根目录安装依赖后，执行文首命令即可运行联调。测试使用官方 2.2.0 客户端、服务端和内存传输。脚本模型通过真实 DSH 进程调用订单查询工具，验证回执、输出字段以及未授权工具的隔离。无需模型密钥。

**业务接入**　按上面的 TypeScript 示例把本地工具 `read_order` 映射到远端 `orders.lookup`，再将返回值加入 Agent 的 `tools`。若每次成功运行都必须调用它，则在 `requiredTools` 中填入本地名称。默认使用 v2 客户端。旧版 `@modelcontextprotocol/sdk` 客户端需显式配置 `clientVersion: 1`。适配器不会自动换签名重试。

**数据和权限**　宿主指定模型可见的描述和 Zod 输入输出契约。输入仅支持标量字段，多余字段会被拒绝。业务授权函数应只做检查，发起调用前和返回结果前都会执行。租户网关还会复核会话。直接调用 `invoke` 时，如需支持会话撤销，请传入 `checkAccess`。服务端仍应单独鉴权，按租户和操作限制凭据权限。

**输出处理**　默认只读取 `structuredContent`，忽略展示文本和元数据。只有远端仅返回单个文本块时，才可选择 `result: 'json'` 解析 JSON，或 `result: 'text'` 保留字符串。两种模式都拒绝多块、二进制或同一响应中同时出现的结构化值。建议用枚举和指定字段的对象缩小模型可见范围。文本通过格式校验后仍可能带有误导性指令。

**使用限制**　默认超时为 10 秒。序列化参数、完整 MCP 响应和校验后的输出分别限制为 64,000 UTF-8 字节。应在传输层另外限制接收大小。授权失败、调用失败、输出不合规和本地取消分别返回 `DENIED`、`TOOL_FAILED`、`INVALID_OUTPUT`、`ABORTED`。取消和撤权均无法撤销已发生的写入，涉及外部副作用的操作应在服务端实现幂等和状态核对。
