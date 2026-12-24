# Use DSH plugins in any application

[中文说明](#中文说明) · [Start from a general agent](../examples/templates/general.mjs) · [Upstream SDK](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/sdk/client/README.md)

Start in a project with [the SDK installed](distribution.md). Decide how the application will use each extension.

| You already have | Use | What happens |
| --- | --- | --- |
| A [community package or repository](community.md) | `add plugin` (alias of `plugins install`), `plugins search`, `tools`, `call` | Pin the source and discover tools automatically in DSH |
| A tested plugin from the [catalog](plugin-catalog.md) | `plugins install` and `loadPlugins` | Install exact versions and reuse the project manifest |
| A trusted npm package, local package directory or compiled JS plugin | `plugins inspect` and `loadDshPlugin` | Inspect the model-visible inventory, review it, then declare the expected tools |
| A DSH SDK profile with custom patches, services or multiple mounts | [Native client](#native-client) | Pass the original configuration to DSH in a separate trusted application |
| A remote MCP server or instructions | [MCP](mcp.md) and [Skills](skills.md) | Give a host-authorized tool and selected instructions to `createAgent` |

## One config for skills, plugins and MCP

`dsh.extensions.json` declares reviewed extensions once (new in `0.12.0`; `0.11.0` uses `dsh-app plugins install` and programmatic `loadExtensions` options). Add entries with the CLI, then pass the file to `createAgent`, a preset/composed `createApp`, or `loadExtensions`:

```sh
npx --no-install dsh-app add skill ./skills/returns
npx --no-install dsh-app add mcp https://mcp.example.com/mcp --tools lookup_order --id orders
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # review, then --trust
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust --config dsh.extensions.json   # also register in the extension config
```

`createAgent({ extensions })` loads extensions lazily and retries a failed load on the next call (a successful load is cached); `createApp` presets and composed configs accept the same `extensions` value. `add mcp` rejects cross-server local tool-name collisions and invalid existing configs before writing; an MCP `cwd` resolves relative to the config directory; MCP connections and tool calls honor `AbortSignal`; the MCP SDK is loaded lazily only when an MCP extension is used.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({ extensions: './dsh.extensions.json', model: 'deepseek' })
```

`add plugin` writes the reviewed pin to `plugins.json`, which `dsh.extensions.json` references through `manifests` (or list `plugins` directly). `add skill` stores a local Skill path; `add mcp` connects, probes the server's tools and records an entry with `allow: { tenants: ["local"] }`. Relative paths resolve from the config file directory; unknown keys and versions other than `1` are rejected, and JSON cannot express `tools` functions or custom grants. The thin [capabilities layer](capabilities.md) reuses the same DSH runtime: `dsh-app capabilities list|tools|call|enable|disable` exposes native read-only `web` and installed tool-capable DSH plugins under `dsh.capabilities.json` (no plugin tool exposed until allowlisted; plugin code runs in a warm DSH child worker). `examples/dsh-plugins.json` holds four manifest-verified official presets (`todo`, `time-context`, `tool-jobs`, `timeline`); other official presets — including `tool-present` (its probe presents a host path and is platform-dependent) — are docs-only install commands in P1 (see [Official DSH presets](capabilities.md)). P2 adds write-tool approval (policy `approval` + runtime `approval.reviewer`/`reconcile`/`summary`), enterprise policy store/PostgreSQL/per-tenant quotas/audit events, the official connector catalog (`examples/dsh-connectors.json`, 7 bundles, `dsh-app connectors list [term] [--json]`, profile-level `dsh plugin --profile web add`; no `dsh-app connectors install` wrapper) and the docs-only P3 MCP presets catalog (`examples/mcp-presets.json`, 20 unverified presets); see [Capabilities](capabilities.md). `--tools` for `add mcp` matches remote tool names; local tool names are derived from them. CLI config writes (`add skill`, `add mcp`, `add plugin --trust --config`) serialize on `<config>.lock`: slow work happens before the lock, and inside the lock the CLI re-reads the latest config, validates and saves atomically (about 2 seconds lock wait → `INVALID_INPUT` retry; stale locks older than 30 seconds cleaned), so concurrent additions preserve other entries. Global `--json`/`--markdown` flags are stripped only before a literal `--`, so `add mcp <cmd> ... -- --json` passes `--json` to the server args. Manifest and report reads are bounded to regular files up to 4 MiB without following symlinks (fixed `INVALID_INPUT` for symlink/directory/missing/oversized; malformed JSON stays `INVALID_MANIFEST`). See [Load DSH extensions](app-extensions.en.md#dshextensionsjson), [MCP](mcp.md#add-an-mcp-server-from-the-cli) and [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

## DSH versions and compatibility matrix

DSH `0.3.0-rc.4` requires Node.js `^24.22.3 || >=26.13.1` for the DSH-backed runtime (Node 25 is unsupported; Node 22+ remains supported for core/host-only use). The SDK pins its eight optional `@deepseek-ai/*` DSH packages (client, tools, model adapter, market index, boot, credentials, web tools) at **`0.3.0-rc.4`** (npm `latest` and `next` at the time of this upgrade); the lockfile resolves `@deepseek-ai/dsh`, the DSH runtime/UI packages and `dsh-sdk-minimal` in the same `0.3.0-rc.4` line. `dsh-app doctor` and plugin reports print the resolved client/runtime versions. Official example plugins in [examples/dsh-plugins.json](../examples/dsh-plugins.json) (`@deepseek-ai/dsh-tool-todo`, `@deepseek-ai/dsh-time-context`) and the [plugin-kit demo reports](../examples/plugin-kit/) use the same `0.3.0-rc.4` release on `main`. **Version note:** the published npm `0.12.0` (and the `v0.12.0` Release archives) pin these optional DSH packages and the official presets in `examples/dsh-plugins.json` at `0.2.2-rc.5`, and their DSH-backed runtime needs Node.js `>=24.9.0` (`dsh-app doctor` reports `dshNodeMinimum: '>=24.9.0'`). DSH `0.3.0-rc.4` and the `^24.22.3 || >=26.13.1` range describe `main` (Unreleased) and ship with the next release; Node.js 24.24+ satisfies both.

`.github/workflows/dsh-matrix.yml` runs nightly (03:17 UTC) and on `workflow_dispatch` with four jobs: `dsh-pinned` runs doctor and the DSH-facing tests against the pinned `0.3.0-rc.4` lockfile; `dsh-next` installs the `next` dist-tag in an isolated prefix (currently the same `0.3.0-rc.4`, report-only and tracked in one issue); `no-dsh` tests the core/host path without the optional DSH packages; and `node22` type-checks on Node.js 22, records the doctor warning while DSH is installed, then verifies the no-DSH path. See [CHANGELOG](../CHANGELOG.md).

## From a package to a running agent

Inspect **only trusted code**. Inspection starts a DSH process with the selected module and a local scripted model. The SDK never asks to run a tool during inspection. Module initialization can still access files and the network. It is not sandboxed.

```sh
npm install --ignore-scripts --save-exact @deepseek-ai/dsh-tool-todo@0.3.0-rc.4
printf '%s\n' '{"version":"0.3.0-rc.4","config":{"allowParallelInProgress":false}}' > todo-options.json
npx --no-install dsh-app plugins inspect @deepseek-ai/dsh-tool-todo --options todo-options.json --json
```

Expect `tools` to contain `todo_write`. Keep the reviewed list in host code. Never feed the inventory straight back into an automated grant. Save the following as `todo.mjs` and run `node todo.mjs`.

```js
import { createAgent, loadDshPlugin } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const todo = await loadDshPlugin('@deepseek-ai/dsh-tool-todo', {
  from: import.meta.url,
  version: '0.3.0-rc.4',
  config: { allowParallelInProgress: false },
  tools: ['todo_write'],
})
const agent = createAgent({
  plugins: [todo],
  model: {
    script: scripted(
      { tool: 'todo_write', args: { todos: [{ content: 'Review policy', status: 'pending' }] } },
      'Done',
    ),
  },
})
const result = await agent.run('Create one review task.', { tenant: 'demo', user: 'lin' })
console.log(result.executedTools)
```

The script requests one real tool call without a hosted model. The task list lives in this turn's DSH process. Use a business API for persistent tasks. A plugin registration probe checks visibility. For exact output checks, write a [manifest probe](plugin-compatibility.md).

## Local development

```sh
npx --no-install dsh-app plugins create service-ticket
npx --no-install dsh-app plugins inspect ./dsh-plugin-service-ticket
npx --no-install dsh-app plugins verify ./dsh-plugin-service-ticket/plugins.json
```

For plugin authors and CI, the separate [`@yuhangwu97/dsh-app-plugin-kit`](plugin-kit.md) package ships `dsh-plugin test|report|badge|matrix`: `test`/`report` run the same verification engine as `dsh-app plugins verify|report` and can write `schemaVersion: 1` reports; `badge` renders an SVG badge and `matrix` combines reports into a self-contained HTML compatibility matrix.

`inspectDshPlugin(source, options)` returns the plugin ID, package, version, tools, profile and whether a context marker matched. The CLI accepts the same options in a local JSON file. Set `contextIncludes` for a context-only module. With no observable tools or marker the check fails. `loadDshPlugin(source, { ...options, tools })` resolves metadata without executing the plugin. `agent.ready()` verifies the full declared inventory. A partial list fails if extra tools appear. Additional undeclared tools also stop forwarding on subsequent model requests.

- Package names resolve from the working directory or the host module given by `from`. Use a Node-resolvable JavaScript entry. A package directory must contain a named, versioned package. Specify an exact version to guard against drift.
- Use an explicit path such as `./custom/index.mjs` or a local file URL for a compiled module. This selects only that file, with no package version or bundle semantics. Set `id` if the default file stem collides.
- A simple `dsh.bundle.patch` can contain one self-insert with an ID, matching package name and optional config. Host values override top-level config keys. Complex patches need native DSH. Plugins that require other services can fail in `sdk-minimal`.
- Keep paths, configuration, plugin source and model credentials in trusted host code. DSH plugin code runs with the worker's operating system privileges. Enforce sensitive per-user operations in a [business tool](node-api.md) or [MCP adapter](mcp.md).

## Native client

`@yuhangwu97/dsh-app-sdk/native` re-exports the project's pinned upstream `@deepseek-ai/dsh-sdk-client` (`0.3.0-rc.4`). It gives a trusted host access to the upstream session and protocol APIs. The following example starts an SDK-compatible profile and closes it after the handshake.

```js
import { DeepSeekHarness } from '@yuhangwu97/dsh-app-sdk/native'

export async function checkNativeProfile({ profile, patches, dshHome, cwd, env }) {
  const client = new DeepSeekHarness({ profile, patches, dshHome, cwd, processCwd: cwd, env })
  try {
    await client.start()
  } finally {
    await client.close()
  }
}
```

Choose a dedicated worker, directory and minimal environment. Use the [upstream profile rules](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md). This interface does **not** apply the tenant gateway, tool inventory checks, quotas, credential relay or file and shell restrictions of the application SDK. Avoid exposing it to HTTP request parameters. A successful handshake does not establish plugin or business compatibility.

## 中文说明

对于 npm 包和 GitHub 仓库，先用[社区插件接入](community.md#中文说明)自动识别已注册的工具。下文介绍手动加载本地模块和使用原生配置的方式。

在[已安装 SDK](distribution.md#中文说明) 的项目里，按用途选择入口。

1. **直接用现成插件**。运行 `npx --no-install dsh-app plugins install calculator clock`，通过 `loadPlugins('./plugins.json')` 加载[内置目录](plugin-catalog.md)的固定版本。
2. **接入目录外的开源插件**。按文首示例安装官方任务清单插件（`0.3.0-rc.4`），运行 `plugins inspect` 确认模型能看到 `todo_write`。缺少 `allowParallelInProgress` 时，插件可能启动却没有注册工具。将审查过的配置和工具名写入 `loadDshPlugin`。运行 `todo.mjs` 可真实调用一次工具，退出后示例清单随进程销毁。
3. **开发本地插件**。按上面的命令创建工单插件，检查目录，执行清单中的样例调用。也可以直接传入编译后的 `./custom/index.mjs` 或本地文件 URL。直接指定文件只加载该入口，不解析包版本或补丁。
4. **沿用 DSH 原生工程**。多入口组合包、自定义服务、复杂补丁和会话管理使用 [原生客户端](#native-client)。入口从同一版本的上游 SDK 直接导出。宿主需单独管理进程、凭证、目录、网络和租户边界，应用网关的鉴权和配额不会自动生效。

`inspectDshPlugin` 会运行可信插件的初始化代码，使用本地脚本模型，不主动调用工具。上下文插件需指定 `contextIncludes` 标记。能力层（`/capabilities`）复用同一 DSH 运行时：`dsh-app capabilities list|tools|call|enable|disable` 在 `dsh.capabilities.json` 策略下暴露原生只读 `web` 与已安装的工具型 DSH 插件（未加入白名单前不暴露插件工具；插件代码在温热的 DSH 子进程 worker 中运行）。`examples/dsh-plugins.json` 含 4 个经清单验证的官方预设（`todo`、`time-context`、`tool-jobs`、`timeline`）；其余官方预设——包括 `tool-present`（其探针呈现主机路径、依赖平台）——在 P1 为仅文档安装指令（见[官方 DSH 预设](capabilities.zh-CN.md#官方-dsh-预设)）。P2 新增写工具审批（策略 `approval` + 运行时 `approval.reviewer`/`reconcile`/`summary`）、企业策略存储/PostgreSQL/按租户配额/审计事件、官方连接器目录（`examples/dsh-connectors.json`，7 个 bundle，`dsh-app connectors list [term] [--json]`，DSH profile 级 `dsh plugin --profile web add`；无 `dsh-app connectors install` 包装）与仅文档的 P3 MCP 预设目录（`examples/mcp-presets.json`，20 个未验证预设）；见[能力层](capabilities.zh-CN.md)。检查时请确认包版本、工具名称和实际行为。工具清单与报告文件只接受不超过 4 MiB 的普通文件且不跟随符号链接（见 [plugin-kit](plugin-kit.zh-CN.md)）；写入 `dsh.extensions.json` 的 `add` 命令在锁外完成耗时工作，再在 `<config>.lock` 下合并并原子保存。`--json`/`--markdown` 全局参数只在字面量 `--` 之前剥离。工具清单需由宿主审核，禁止将探测结果自动转为授权。运行期收到额外工具时，请求会被拒绝。插件能以工作进程的系统权限运行，敏感操作应接入带用户授权的业务工具或 [MCP](mcp.md#中文说明)。

通用加载器支持 Node 可解析的 JavaScript 单入口，以及只将包自身挂载一次的 `dsh.bundle.patch`。宿主配置按顶层键覆盖默认配置。复杂补丁不会被静默丢弃。依赖 Web UI、额外系统服务或其他 profile 的插件需要在对应环境验证。
