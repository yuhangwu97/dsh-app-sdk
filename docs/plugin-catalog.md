# Install and reuse DSH plugins

[中文说明](#项目接入) · [Writing a compatibility probe](plugin-compatibility.md)

[Inspect a trusted local plugin or use the native client](dsh.md) · [接入其他 DSH 插件](dsh.md#中文说明)

## Install in an application

Install `@yuhangwu97/dsh-app-sdk` first (`npm install @yuhangwu97/dsh-app-sdk`). Run the following in an npm project with a `package.json`. Review packages and probe inputs before executing them.

```sh
npx --no-install dsh-app plugins search
npx --no-install dsh-app plugins search 计算 --local
npx --no-install dsh-app plugins install calculator clock --dry-run
npx --no-install dsh-app plugins install calculator clock
npx --no-install dsh-app plugins list --json
npx --no-install dsh-app plugins report plugins.json --markdown
```

Use `search --local` for the bundled catalog. A keyword without `--local` searches the [community](community.md). Search by ID, package, tool name or bilingual description. Use `--json` to parse the results. `install` accepts one or more listed IDs, package names or exact package-version pairs. For other packages use [automatic tool discovery](community.md) or supply [a reviewed manifest](plugin-development.md).

| ID | Tested package | Verified behavior |
| --- | --- | --- |
| `calculator` | [dsh-plugin-calculator 0.2.1](https://www.npmjs.com/package/dsh-plugin-calculator/v/0.2.1) | Four registered tools. `evaluate_expression` returns 391 for 17 × 23. |
| `clock` | [dsh-message-datetime 0.1.3](https://www.npmjs.com/package/dsh-message-datetime/v/0.1.3) | A current-time marker reaches the model request. |
| `todo` | [@deepseek-ai/dsh-tool-todo 0.3.0-rc.4](https://www.npmjs.com/package/@deepseek-ai/dsh-tool-todo/v/0.3.0-rc.4) | `todo_write` records a pending item in this run. The SDK discards the session on close. |
| `time-context` | [@deepseek-ai/dsh-time-context 0.3.0-rc.4](https://www.npmjs.com/package/@deepseek-ai/dsh-time-context/v/0.3.0-rc.4) | A time-sampling marker reaches the model request. |
| `tool-jobs` | [@deepseek-ai/dsh-tool-jobs 0.3.0-rc.4](https://www.npmjs.com/package/@deepseek-ai/dsh-tool-jobs/v/0.3.0-rc.4) | `job_list` returns `(no background jobs)`; `job_output`/`job_kill` registered. Official preset. |
| `timeline` | [@deepseek-ai/dsh-timeline 0.3.0-rc.4](https://www.npmjs.com/package/@deepseek-ai/dsh-timeline/v/0.3.0-rc.4) | `timeline_pull` returns the empty plan tree; `allowTodo: true` keeps `todo` usable together. Official preset. |
| `decimal` | [@qqiqiq/dsh-calculator 1.2.0](https://www.npmjs.com/package/@qqiqiq/dsh-calculator/v/1.2.0) | `calculate` returns 0.3 for 0.1 + 0.2 in exact mode. This plugin adds calculation instructions to the prompt. Verified on DSH 0.2.2-rc.5; fails `RUNTIME_FAILED` under DSH 0.3.0-rc.4 pending an upstream fix. |
| `noatmark` | [noatmark-dsh-plugin 0.1.0](https://www.npmjs.com/package/noatmark-dsh-plugin/v/0.1.0) | Four registered tools. `sanitize_csv` escapes a synthetic formula cell. Direct manifest verify passes on DSH 0.3.0-rc.4; bundle install (`--trust`) fails discovery pending an upstream fix (last full pass on 0.2.2-rc.5). |

## Official DSH presets

The official preset manifest is [`examples/dsh-plugins.json`](../examples/dsh-plugins.json): all entries are `@deepseek-ai/*` pinned at `0.3.0-rc.4`. It contains four **manifest-verified** presets: `todo` (`todo_write` probe), `time-context` (context marker), `tool-jobs` (`job_list` probe) and `timeline` (`timeline_pull` probe; `allowTodo: true`). `tool-present` is docs-only because its probe presents a host path (`/usr/bin/env`) and is platform-dependent. Install them with `dsh-app plugins install todo tool-jobs` (or `--dry-run` first), verify with `dsh-app plugins verify examples/dsh-plugins.json` or `dsh-plugin test`, then allowlist their tools per tenant/app with `dsh-app capabilities enable <tool...>` under `dsh.capabilities.json`.

Eleven more official presets are **docs-only install commands** in P1 (not manifest/catalog entries until verified): `@deepseek-ai/dsh-tool-web` (`tool-web`), `@deepseek-ai/dsh-web-fetch-http` (`web-fetch-http`), `@deepseek-ai/dsh-tool-ask-user` (`tool-ask-user`), `@deepseek-ai/dsh-plan-mode` (`plan-mode`), `@deepseek-ai/dsh-tool-goal` (`tool-goal`), `@deepseek-ai/dsh-tool-schedule` (`tool-schedule`), `@deepseek-ai/dsh-tool-skill` (`tool-skill`), `@deepseek-ai/dsh-experimental-session-search` (`session-search`), `@deepseek-ai/dsh-experimental-auto-review` (`auto-review`), `@deepseek-ai/dsh-token-meter` (`token-meter`) and `@deepseek-ai/dsh-tool-present` (`tool-present`; probe presents a host path, platform-dependent — install with `dsh-app plugins install @deepseek-ai/dsh-tool-present@0.3.0-rc.4` and verify on your platform). Install with `dsh-app plugins install @deepseek-ai/<package>@0.3.0-rc.4 --trust` after review, then enable tools.

**Excluded from app-runtime presets:** `dsh-tool-fs`/`dsh-tool-fs-search`, `dsh-tool-bash`, `dsh-tool-pwsh`/`dsh-pwsh-sandbox`, `dsh-tool-terminal`, `cordis*`, `worktree*` and `office-frame*` packages — the SDK's DSH child deliberately disables OS tools. Official web presets (`tool-web`, `web-fetch-http`) are preferred when the DSH runtime is present; the native read-only `web` pack is the host-mode/enterprise-controlled fallback. When a preset tool name collides with a native tool (for example `web_search`) or another plugin tool, the capability runtime assigns a deterministic host alias (`<prefix>_<original>`, `_2` suffix; see [Capabilities](capabilities.md) (section "Tool names, collisions and aliases")); allowlists and CLI `call` use that alias. Official connector bundles (Feishu/WeCom/DingTalk/Tencent Meeting/Notion/Tencent Docs/Linear) are listed in [`examples/dsh-connectors.json`](../examples/dsh-connectors.json) (7 DSH `0.3.0-rc.4` bundles; `dsh-app connectors list [term] [--json]`; install at the DSH profile level with `dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4`; not app-runtime presets; host-owned OAuth/permissions; no `dsh-app connectors install` wrapper — remaining optional). Reviewed P3 MCP/plugin presets are docs-only in [`examples/mcp-presets.json`](../examples/mcp-presets.json) (20 entries; isolated install verification 2026-12-24: 3 verified pins — `modlens`, `dsh-genui`, `next-ai-drawio` — 7 failed, 3 skipped, 4 dry-run, 1 not-found, 2 not-applicable; 17 unverified; `pin: 'verified'` scoped to the isolated check only — not plugin-kit matrix/global DSH compatibility/app-runtime adoption; all `appRuntimePreset: false`; no automatic install/adoption). Plugin installs record a local registry (`.dsh-plugins/registry.v1.json`) and support explicit `dsh-app plugins rollback <id> [--dry-run] [--trust]` (local snapshots; single-level previous consumed; no remote registry/auto upgrades/tarball integrity/GC). See [Capabilities](capabilities.md) (sections "Write-tool approval", "Enterprise policy store, quotas and audit", "Official connectors catalog" and "P3 reviewed MCP presets") and [Enterprise capability layer design](enterprise-capability-design.md).

On macOS arm64 with Node.js 24.24.0 and DSH 0.3.0-rc.4, six of the eight catalog entries passed `dsh-app plugins verify`: `calculator` (`evaluate_expression`), `clock` (context marker), `todo` (`todo_write`, DSH 0.3.0-rc.4), `time-context` (context marker, DSH 0.3.0-rc.4), `tool-jobs` (`job_list`) and `timeline` (`timeline_pull`), via `examples/plugins.json` and `examples/dsh-plugins.json`. `dsh-app plugins verify examples/dsh-plugins.json` passes for all four manifest presets. The `tool-present` probe was moved out of the manifest (to docs-only) because it presents a host path (`/usr/bin/env`) and is platform-dependent; CI on Ubuntu hit `TOOL_FAILED` while macOS passed. The two community plugins are not fully compatible with DSH 0.3.0-rc.4 as published: `noatmark` (`noatmark-dsh-plugin@0.1.0`) passes a direct manifest verify (`sanitize_csv`) but its bundle install (`dsh-app plugins install ... --trust`, using its `dsh.bundle.patch`) fails discovery with `PLUGIN_CAPABILITY_MISSING`; `@qqiqiq/dsh-calculator@1.2.0` (and `1.2.1`) (`decimal`) fails with `RUNTIME_FAILED` because its `system-prompt/assemble` listener needs an upstream DSH 0.3 fix. Both were last fully verified against DSH 0.2.2-rc.5, and need upstream plugin releases for DSH 0.3. The probes used local scripted model responses. Only the named probes and markers were checked. Inspect the [original two entries](../examples/plugins.json), [upstream plugins](../examples/dsh-plugins.json) and [community extension](../examples/community-plugins.json) for exact parameters.

The installation command invokes [npm install](https://docs.npmjs.com/cli/v11/commands/npm-install/) with exact versions, lifecycle scripts disabled and workspaces disabled. It updates the current npm package and lockfile using your configured registry. It verifies package resolution and writes `plugins.json` in the current directory. Repeating an install preserves matching entries and their existing configuration. It rejects conflicting IDs, tool names, versions and dependency ranges. A concurrent SDK install in the same directory is refused. If interrupted, confirm the process has exited before removing a stale `.dsh-app-install.lock`.

`--dry-run` only plans changes. Review the project diff after installation. npm can change dependencies before a later check fails. The manifest is written last. Disabling lifecycle scripts does not sandbox runtime code. `list` checks local package resolution only. `report` actually starts DSH and may run each configured probe twice. Other plugins can still be installed manually and declared in a [custom manifest](plugin-compatibility.md).

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'
import { searchPlugins } from '@yuhangwu97/dsh-app-sdk/tooling'

console.log(searchPlugins('todo_write'))
const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
console.log(await createAgent({ plugins }).ready())
```

## Reuse an existing DSH profile

The SDK can read the pinned calculator and clock bundles from an explicit `sdk-minimal` profile. This path leaves the profile unchanged. For a reproducible test use a separate DSH home with [the DSH CLI](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/cli-help.md) and pnpm installed.

```sh
export DSH_HOME="$PWD/.demo-dsh"
dsh --profile sdk-minimal --dump-default-config >/dev/null
dsh plugin --profile sdk-minimal add --save-exact --ignore-scripts dsh-plugin-calculator@0.2.1 dsh-message-datetime@0.1.3
npx --no-install dsh-app plugins report --profile "$DSH_HOME/profiles/sdk-minimal" --markdown
```

```js
import { join } from 'node:path'
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadProfilePlugins } from '@yuhangwu97/dsh-app-sdk/tooling'

const plugins = await loadProfilePlugins(join(process.env.DSH_HOME, 'profiles', 'sdk-minimal'))
const agent = createAgent({ plugins })
console.log(await agent.ready())
```

The loader resolves the installed entries and uses their default configuration. It requires the base `@deepseek-ai/dsh-sdk-minimal` bundle first, followed by one or both tested bundles at exact versions. Both Cordis layers must contain only an empty list and optional full-line comments. Unknown bundles, overrides, missing files or dependency ranges fail closed. No profile scripts, credentials or session history are imported. Each run still launches in its own temporary DSH home.

## 项目接入

官方连接器在 [`examples/dsh-connectors.json`](../examples/dsh-connectors.json)（7 个 DSH `0.3.0-rc.4` bundle；`dsh-app connectors list [term] [--json]`；DSH profile 级安装 `dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4`；非应用运行时预设；宿主自有 OAuth/权限；`dsh-app connectors install` 包装仍为剩余可选项）；P3 经审查的 MCP/插件预设在 [`examples/mcp-presets.json`](../examples/mcp-presets.json)（20 个未验证预设；安装前审查源码/版本/`engines.dsh`/DSH 0.3/权限；不自动安装或接入）。详见[能力层](capabilities.zh-CN.md)。

官方 DSH 预设在[能力层文档的官方预设](capabilities.zh-CN.md#官方-dsh-预设)一节；`examples/dsh-plugins.json` 包含 4 个经清单验证的预设（`todo`、`time-context`、`tool-jobs`、`timeline`），其余 11 个官方预设（`tool-web`、`web-fetch-http`、`tool-ask-user`、`plan-mode`、`tool-goal`、`tool-schedule`、`tool-skill`、`session-search`、`auto-review`、`token-meter`、`tool-present`）在 P1 为仅文档安装指令（`tool-present` 的探针呈现主机路径、依赖平台，安装后请先在所在平台校验）；应用运行时预设排除 fs/bash/pwsh/terminal/cordis/worktree/office-frame。

在已安装 SDK 的 npm 项目中执行文首命令。带搜索词时用 `search --local` 按中英文关键词、工具名和包名查询内置目录。`install --dry-run` 只列出计划。确认包来源后执行 `install`，它会更新项目依赖、锁文件和当前目录的 `plugins.json`，跳过 npm 生命周期脚本。`list` 核对已安装版本。`report` 会真正运行插件并验证声明的探针。请先审查插件及探针，再接入业务数据。

重复安装保留已有配置。若项目已经使用不同版本、版本范围或冲突的工具名，命令会停止。npm 更新和清单写入是两个操作，失败后请检查依赖文件的改动。需要接入目录之外的包时，可使用[社区插件自动发现](community.md#中文说明)，也可自行编写清单并运行兼容性检查。

如果已经用原生 DSH 安装计算器或时钟，可显式传入 `sdk-minimal` 目录，直接使用现有依赖。此路径只支持上表中的 `calculator` 和 `clock` 及其精确版本，且不支持自定义 Cordis 配置。任务清单、时间上下文、精确小数和文本清理插件走项目级安装。另见[市场检索、清单安装与插件模板](plugin-development.md#中文说明)。
