# Search, install and call DSH community plugins

[DSH ecosystem patterns](ecosystem.md) · Project skills, task planning, popular plugins and usage

[简体中文](#中文说明) · [Install the SDK](distribution.md) · [Runnable checks](../examples/community.mjs) · [DSH market format](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)

Run these commands from an npm project with the SDK installed. The SDK asks DSH for the tools and input schemas each plugin actually registers. A compatible plugin needs no SDK adapter, hardcoded tool names or hand-written manifest. Direct calls use a local scripted model and require no model API key.

**Already installed the plugin with npm?** With [SDK v0.12.0](distribution.md), [reuse the application lockfile](plugin-compatibility.md#reuse-installed-npm-plugins) and declare the exact package and tool inventory in [plugins.json](../examples/installed-plugins.json). Omit `community` to resolve from the application's dependencies. The commands below use a separate store.

## Try a calculation

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

`dsh-app add plugin <selector> [--dry-run|--trust] [--config file]` (new in `0.12.0`; `--config=file` also accepted) is a short alias of `dsh-app plugins install <selector>` for community pins, and `--trust --config <file>` also registers the pinned plugin in the extension config's `plugins[]` (entry `{ id, source, trust: true, version, tools, config?, contextIncludes? }` with `source` relative to the config directory under `.dsh-plugins/<sha256(selector)>/node_modules/<package>`). Registration runs under the exclusive `<config>.lock` after the install finishes: it re-reads and merges the latest config (preserving entries added during install and existing keys), writes `{ version: 1, plugins: [...] }` when the config is missing, is idempotent for the same selector, validates without writing on `--dry-run --config`, and fails closed without writing on duplicate plugin id/source/tool (against `plugins`, `mcp` or manifest tools), invalid config or reserved IDs. A lock wait over about 2 seconds returns `INVALID_INPUT` with a retry hint (stale locks older than 30 seconds or non-regular are cleaned). If the install succeeds but the config write fails, the plugin remains installed in `plugins.json` and the CLI reports `INVALID_INPUT`; see [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

Review [the npm release](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) and its dependencies. Preview resolves a selector and writes nothing. It cannot establish that a package will load. **Only use the following commands for trusted code.** Installation with `--trust`, inspection, restore and invocation run third-party code with the worker's access to files and network.

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
```

The result is `{"tool":"calc","text":"15 + 27 * sqrt(9) = 96"}`. Use `--file args.json` instead of inline JSON for complex inputs. `tools` and `call` accept `--manifest path` and `--timeout 30000` in milliseconds. The CLI runs just the declaring plugin for a direct call. A missing receipt or timeout can occur after an external side effect. Check business state before retrying a write.

## Install from GitHub

Use the repository selector from search, including any subdirectory. Preview resolves a moving HEAD. Review the returned commit and use its full SHA for installation. The following example uses [a reviewed revision of dsh-units](https://github.com/TYEclipse/dsh-units/tree/c2ddd12d56e3bc027eb72cb0e166f86e4417962b).

```sh
npx --no-install dsh-app plugins search dsh-units --github
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units --dry-run
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units#c2ddd12d56e3bc027eb72cb0e166f86e4417962b --trust
npx --no-install dsh-app plugins call convert_unit '{"value":2,"from":"km","to":"m"}'
```

## Embed in a Node.js application

Keep package selection and installation in a trusted setup step. Use a reviewed pin, even if the search order changes.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import {
  searchPluginDirectory,
  installCommunityPlugin,
  describePluginTools,
  callPluginTool,
} from '@yuhangwu97/dsh-app-sdk/tooling'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const page = await searchPluginDirectory('dsh-calc-tool', { limit: 5 })
console.log(page.matches.map(p => [p.title, p.selector]), page.unavailable)
const approved = 'dsh-calc-tool@0.1.0'
await installCommunityPlugin(approved, { trust: true })

// At service startup
const plugins = await loadPlugins('./plugins.json')
console.log(await describePluginTools(plugins))
console.log(await callPluginTool(plugins, 'calc', { expression: '17 * 23' }))

// Supply your existing model when an agent should choose tools.
export function assistant(model) {
  return createAgent({ model, plugins })
}
```

The SDK runs the plugin array you pass. Filter it against the caller's permissions first. A direct call validates the declared tool and JSON arguments, then returns its text receipt. It does not apply tenant authorization or business approval. Keep installation, arbitrary manifest paths and raw tool selection out of public request handlers.

## Limit a shared manifest to approved plugins

**Available since `@yuhangwu97/dsh-app-sdk@0.1.0`.** (Older `dev.11` archives support `loadPlugins` above.) When several services share a reviewed manifest, use `loadApprovedPlugins` at startup to give each service only its approved packages. For example, an expense assistant can reuse the existing calculator without loading a separate document plugin.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadApprovedPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const plugins = await loadApprovedPlugins('./plugins.json', {
  trust: true,
  allow: { 'dsh-calc-tool@0.1.0': ['calc'] },
})

export function expenseAssistant(model) {
  return createAgent({ model, plugins })
}
```

Use exact `package@version` keys or the full `github:owner/repo[/dir]#commit` selector from the manifest. Each list must match the plugin's entire declared tool set, in any order. Approving one of several tools rejects the package. Missing pins, missing tools, duplicate selections and empty grants fail closed. Context-only extensions require the separate `loadPlugins` path.

The loader validates the shared manifest and resolves only selected packages already installed on this worker. It never downloads or starts a plugin. Calling `agent.ready()`, `agent.run()` or `callPluginTool` runs third-party code and checks actual registration. Review the whole package, its configuration, context hooks and dependencies before setting `trust: true`. Keep the manifest and policy under host control. The allowlist does not sandbox the plugin or authorize an end user.

For a direct call without a model key, build the `main` checkout, review the pinned package and dependencies, and run the trusted installation step above with `node dist/cli.js` in place of `npx --no-install dsh-app`. From the same source root, run [the calculator example](../examples/approved-plugins.mjs) with `node examples/approved-plugins.mjs --trust`.

## Batch compatibility checks

[Select plugins and download a project](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/#batch). The download includes the current batch runner with the pinned preview runtime. Build the `v0.8.0` checkout to use the CLI and SDK examples below.

For repository checks run [Check plugin compatibility](https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/plugin-batch.yml) manually on `main`. The default `dry-run` checks pins. Only choose `discover` or `call` after reviewing the checked-in manifest and dependencies. Both execute third-party code. The `call` job requires every result to match. Download the validated `plugin-batch-report` artifact within seven days. Open `plugin-batch.json` in the report viewer for execution modes. A preview is a plan only.

Use the current source checkout for this command. Review [the sample manifest](../examples/plugin-batch.json) and dependencies first. The default preview validates the entire file offline and returns a `dsh-batch-plan/1` list of pins. It downloads and runs nothing.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js plugins batch examples/plugin-batch.json --json
```

Use a disposable worker without customer data or credentials. **`--trust` runs third-party code** during installation and discovery. Run from a writable project with the SDK installed. Each pin uses a separate `.dsh-batch-*` directory under that project so it can resolve shared DSH dependencies. The runner removes the directory on completion. Plugins can access host files and the network with the worker's permissions. Add `--call` only for reviewed, side-effect-free inputs. Calls are never retried by the batch runner.

```sh
node dist/cli.js plugins batch examples/plugin-batch.json --trust --call --concurrency 2 --json > batch-results.json
```

The SDK equivalent is `await checkPluginBatch(entries, { trust: true, call: true, concurrency: 2 })`. Concurrency ranges from 1 to 4 and defaults to 2.

- Supply an array of 1–100 unique `selector` pins, up to 4 MiB. Use exact npm versions or GitHub URLs in the form `github:owner/repo[/dir]#<40-hex-commit>`. Optional `config` and `contextIncludes` follow installation options.
- For an invocation, provide both `tool` and JSON object `args` (up to 64,000 serialized bytes). Set `expectedText` for an exact string comparison, including whitespace.
- A `dsh-batch/1` report preserves input order with one `dsh-compat/1` result per pin. It includes selectors, tool names and stage outcomes, excluding raw errors, configuration, inputs and outputs. A failed check records an `errorCode`, continues the batch and makes the CLI exit 1 after writing the report. Invalid manifests stop before any installs.
- `summary.matched` counts exact matches, `executed` counts successful calls without an expected value, and `skipped` counts calls that never ran. For a CI job requiring a verified response from every plugin, require both `report.ok` and `report.summary.matched === report.summary.total`.

## Choose a source

| Goal | Command or SDK option |
| --- | --- |
| Search both feeds | `plugins search calendar --limit 10 --offset 0 --json` or `searchPluginDirectory('calendar')` |
| List all community results in pages | `plugins search --community --limit 100` |
| Restrict to a DSH format-1 file or URL | `plugins search calendar --index ./index.json` or `{ index: './index.json' }` |
| Search only repository listings | `plugins search calendar --github` or pass `{ githubIndex: './plugins.json' }` with a repository feed in a separate folder |
| Use the six bundled pins offline | `plugins search calendar --local` or `searchPlugins('calendar')` |
| Generate an offline viewer | `plugins browse directory.html --community` or `plugins browse directory.html --index ./index.json` |

By default, the SDK downloads [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)'s independent [format-1 index](https://awesome-dsh-plugin.com/index.json) and [GitHub listings](https://awesome-dsh-plugin.com/plugins.json). The project publishes catalog metadata under CC0. Each plugin has its own license. Search runs locally. If one feed fails, check `unavailable` before interpreting an empty result. Supplying either custom source disables implicit public feeds. A null selector means browse only. An available selector means the SDK can form a command. It does not prove runtime compatibility.

A bare npm name resolves through the market. An exact npm pin goes directly to the configured npm registry unless you supply `--index` to require a matching listing. A custom index alone does not restrict network access during installation. Use a registry mirror and egress controls for private deployments. Use `--community` to disambiguate bundled names.

## Reuse a reviewed project

- Community installs store one dependency tree per pin in `.dsh-plugins/` and record the exact npm version or GitHub commit, tool names and settings in `plugins.json`. The application package and lockfile stay unchanged. Review the manifest before sharing it. Keep secrets out of the file.
- Run `plugins list --json` to check local resolution. After cloning, use `plugins restore --dry-run`, then `plugins restore --trust` or `restoreCommunityPlugins({ trust: true })`. Restore processes community entries sequentially and checks the recorded tools. Earlier successes remain if a later entry fails. Install [bundled dependencies](plugin-catalog.md) with the application. Top-level pins do not freeze transitive dependencies across machines.
- For a supported single-entry plugin use `--options options.json` with optional `id`, `config` or `contextIncludes`. A context-only extension needs a known marker. A tool conflict, mismatched inventory or missing capability stops activation. Use a separate directory for conflicting versions.
- The preview targets DSH `sdk-minimal`, including compatible native bundles and compiled modules. npm lifecycle scripts are disabled. Public GitHub sources need a usable package with built files and supported registry dependencies. Workspaces, build steps, GUI hooks and custom services may need the [native client](dsh.md#native-client). Use an isolated worker for third-party code.
- To repeat the four real examples from a source checkout, review [the pins and inputs](../examples/community.mjs), run `npm ci --ignore-scripts`, `npm run build`, then `node examples/community.mjs --trust`. This installs the four packages, deletes the example's private install directory, restores the manifest, checks the tool list and calls each plugin. No customer data or hosted model is needed.

## 中文说明

**项目已经用 npm 安装了插件？** 使用 v0.12.0 SDK 时，可以[复用已有依赖和锁文件](plugin-compatibility.md#reuse-installed-npm-plugins)。参考[清单示例](../examples/installed-plugins.json)填写精确版本和全部工具名，省略 `community` 字段。即使包没有导出 `./package.json`，也可以通过 `plugins list --json` 检查本地解析。该命令不会执行插件。带 `community` 的清单项始终从隔离目录加载，缺包时不会回退到应用依赖。

在[已安装 SDK 的项目](distribution.md#中文说明)中运行。先搜索，再预演。预演只解析安装目标，不写入文件，也不能判断插件能否运行。

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

**审查源码和依赖后再执行以下命令。** 安装时 SDK 会启动 DSH，自动读取插件注册的工具和参数定义。以下调用使用本地脚本模型，不需要 DeepSeek 密钥。

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
```

实测返回 `15 + 27 * sqrt(9) = 96`。复杂输入可以改用 `plugins call calc --file args.json`。工具列表和调用都支持 `--manifest 路径` 和 `--timeout 毫秒数`。命令行直接调用时只启动声明目标工具的插件。超时或回执丢失后，写操作可能已生效，请先核对业务状态。

### 从共享清单中只加载已批准的包

**此功能随 `@yuhangwu97/dsh-app-sdk@0.1.0` 提供（早期 `dev.11` 发布包仍使用 `loadPlugins`）。** 多个服务共用一份受信清单时，可以按[上面的宿主示例](#limit-a-shared-manifest-to-approved-plugins)调用 `loadApprovedPlugins`。例如报销助手只批准 `dsh-calc-tool@0.1.0` 的 `calc`，同一清单中的其他插件无需安装到它的工作进程。

- `allow` 的键为精确 npm 包版本，或清单中带完整提交号的 GitHub 来源。每个包必须列出它声明的全部工具，顺序不限。只批准多工具包中的一部分、缺少指定版本或工具、重复匹配、空授权都会失败。仅提供上下文的扩展请单独通过 `loadPlugins` 配置。
- 加载阶段校验整份清单，只解析获准且已安装的包，不联网安装，也不执行插件。调用 `agent.ready()`、`agent.run()` 或 `callPluginTool` 时会运行第三方代码并核对实际注册情况。宿主需控制清单和策略，审查完整插件、配置、上下文钩子及依赖，独立落实用户鉴权和进程隔离。
- 在源码根目录构建后，审查插件和依赖，再用 `node dist/cli.js plugins install dsh-calc-tool@0.1.0 --trust` 安装。随后运行 [`node examples/approved-plugins.mjs --trust`](../examples/approved-plugins.mjs) 可直接调用计算器，无需模型密钥。

### 批量检测插件兼容性

[选插件并下载检测项目](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/#batch)。下载包内置当前批量检测逻辑，运行时锁定到预览版本。以下 CLI 和 SDK 示例使用 `main` 源码构建。

仓库维护者也可在 `main` 手动运行 [Check plugin compatibility](https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/plugin-batch.yml)。默认 `dry-run` 只预检版本。审查仓库清单和依赖后再选择 `discover` 或 `call`，这两种模式都会执行第三方代码。`call` 要求所有结果与基准匹配。通过格式校验的报告会在 `plugin-batch-report` 保留七天。将执行模式产出的 `plugin-batch.json` 导入兼容性中心即可查看，预演计划不能作为实测报告。

在当前源码目录运行。先审查[清单示例](../examples/plugin-batch.json)和插件依赖。默认离线校验整份清单，返回 `dsh-batch-plan/1` 预检结果，不下载或执行插件。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js plugins batch examples/plugin-batch.json --json
```

**仅添加 `--trust` 也会在安装和工具发现阶段运行第三方代码。** 从已安装 SDK 的可写项目目录运行。每个插件使用该目录下独立的 `.dsh-batch-*` 临时目录，从父项目解析共享 DSH 依赖，检测结束后自动清理。插件仍可使用执行环境的文件和网络权限，请在没有业务数据和密钥的隔离环境中执行。确认样例无副作用后再加 `--call`，批量检测不会自动重试调用。

```sh
node dist/cli.js plugins batch examples/plugin-batch.json --trust --call --concurrency 2 --json > batch-results.json
```

SDK 对应方法为 `await checkPluginBatch(entries, { trust: true, call: true, concurrency: 2 })`。并发默认 2，可设为 1 至 4。

- 清单使用 JSON 数组，最多 4 MiB，含 1 至 100 个不重复的 `selector`。指定 npm 精确版本或带完整 40 位提交号的 GitHub 来源。可选 `config` 和 `contextIncludes` 与单个插件安装时含义一致。
- 需要调用的条目同时填写 `tool` 和 JSON 对象 `args`，后者序列化后上限 64,000 字节。填写 `expectedText` 后按完整文本比较，包括空格和换行。
- `dsh-batch/1` 报告按原顺序列出每个插件的 `dsh-compat/1` 结果，保留来源、工具名和阶段状态，省略原始异常、配置、参数和输出。清单无效时整批停止。运行中单项失败会记录 `errorCode` 并继续其余项，报告输出后进程以 1 退出。
- `summary.matched` 代表结果完全匹配，`executed` 代表调用成功但缺少预期值，`skipped` 代表未调用。若发布要求所有结果都已核验，CI 应同时检查 `report.ok` 与 `report.summary.matched === report.summary.total`。

### 从哪里找插件

- 默认按关键词搜索 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 维护的两个独立社区数据源，分别覆盖 DSH format-1 市场和只在 GitHub 发布的仓库。索引元数据采用 CC0，使用插件需单独检查许可证。关键词在本地匹配。加 `--json` 可读出总量、分页结果和不可用的来源。没有搜索词时用 `--community` 查看社区，省略参数时只列出内置目录。
- 仅搜索 GitHub 用 `plugins search dsh-units --github`。[GitHub 示例](#install-from-github)支持仓库子目录。预演会解析默认分支，审核后用含完整提交号的结果安装，避免分支变化。实测 `convert_unit` 能把 2 公里换算为 2,000 米。
- 内网使用 `plugins search 工单 --index ./index.json`。指定自有索引后，搜索不会自动回退到公共目录。安装 npm 包时也传入 `--index` 可核对版本。直接指定精确版本会使用本机 npm 源，企业环境还需单独配置镜像和出口策略。
- `plugins search 计算 --local` 只查 6 款内置插件。用 `plugins browse directory.html --community` 下载两个社区目录并生成离线页面。也可把 `--community` 换成 `--index ./index.json` 读取本地快照。未提供安装参数的记录仅供浏览。能生成命令的插件仍要验证运行环境。

### 项目接入和部署

[上面的 JavaScript 示例](#embed-in-a-nodejs-application)展示了宿主 API。准备环境时由开发者审查并安装固定版本。服务启动时调用 `loadPlugins('./plugins.json')`，按业务权限筛选插件，再交给 `createAgent` 或 `callPluginTool`。后者验证参数并读取文本回执。租户鉴权和业务审批由宿主负责，禁止把用户或模型给出的安装目标、清单路径或任意工具名直接交给执行入口。

1. 社区插件独立安装在 `.dsh-plugins/`。项目的 `package.json` 和锁文件保持原样。`plugins.json` 保存来源、版本、工具名和配置。请勿写入凭据。单入口插件可用 `--options options.json` 传入 `id`、`config`、`contextIncludes`。只注入上下文的插件需要提供可验证的标记。
2. 用 `plugins list --json` 核对本地安装状态。换机器后审查项目清单，先用 `plugins restore --dry-run`，再用 `plugins restore --trust` 恢复社区插件。逐项恢复时会核对工具清单，后续失败会保留已成功的项目。顶层版本固定，间接依赖仍可能变化。内置插件随应用依赖安装。
3. 安装、检查工具、恢复、调用都会执行第三方代码。工作进程能访问其权限内的文件和网络，请在隔离环境执行。当前支持能在 `sdk-minimal` 运行的 DSH bundle 和已编译模块。安装时禁用 npm 生命周期脚本。需要编译、桌面界面、工作区依赖或自定义服务的插件，可能仍需[原生 DSH 环境](dsh.md#中文说明)。
4. 从源码运行 `npm ci --ignore-scripts`、`npm run build`，审查[四款社区插件示例](../examples/community.mjs)后执行 `node examples/community.mjs --trust`。它会重新安装、清除示例专用目录、按清单恢复并逐个调用，输出 JSON 实测记录。
