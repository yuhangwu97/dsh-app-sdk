# Discover, test and create plugins

[中文说明](#中文说明) · [Tested catalog](plugin-catalog.md) · [Compatibility reports](plugin-compatibility.md)

The DSH-backed commands (`inspect`, `verify`, `report`, `test`) run against the SDK's pinned optional DSH packages (`0.3.0-rc.4`; npm `latest`/`next` at the time of this upgrade) and require Node.js `^24.22.3 || >=26.13.1`. Run the commands below in an npm project with the [SDK installed](node-api.md#use-it-in-an-existing-service). For plugin-author and CI verification, see [Plugin kit](plugin-kit.md) (`dsh-plugin test|report|badge|matrix`). Use [community search and automatic tool discovery](community.md) for npm and GitHub sources. This page covers the viewer, local snapshots, manual manifests and plugin development.

## Browse plugins offline

```sh
npx --no-install dsh-app plugins browse plugins.html
```

Open `plugins.html` directly in the browser. Search by tool, package or keyword, filter by source, category and check result, then select a row. Choose Preview or Install and click Copy for a command pinned to the catalog version. Run the commands yourself after reviewing the package and its source. Browsing starts no server, fetches no icons and runs no plugin code.

Supply a local market snapshot, an existing [compatibility report](plugin-compatibility.md), or both. The following example assumes you already reviewed and installed the plugins in `plugins.json`. **The report command executes plugin code** and the shell redirects its output to `compatibility.json`. Use a new output name for each HTML file.

```sh
npx --no-install dsh-app plugins report plugins.json --json > compatibility.json
npx --no-install dsh-app plugins browse checked.html --report compatibility.json --index ./index.json
```

From this source checkout, after `npm run build`, use the bundled example for a first run without a market snapshot.

```sh
node dist/cli.js plugins report examples/plugins.json --json > compatibility.json
node dist/cli.js plugins browse checked.html --report compatibility.json
```

The viewer reads schema 1 reports up to 2 MiB, including reports containing failed checks. It shows the recorded environment, individual probes and the combined result for that manifest. Click the summary to filter to the tested set. A registration check alone appears as **Registered only**. **Probe passed** requires a successful tool result or a context check. The viewer cannot authenticate an imported report or certify package safety. Repeat the checks after changing your dependencies, configuration or environment.

Only matching SDK IDs, names and exact versions share a row with a report. Other tested packages appear separately. Market entries with a matching default npm source, name and version share a catalog row. With `plugins browse directory.html --community`, supported npm and GitHub listings include preview and trust commands. Other rows explain why they are browse only. The HTML embeds display metadata and report identifiers, so review the file before sharing it.

## Search a market snapshot

```sh
npx --no-install dsh-app plugins discover ./index.json decimal --json
npx --no-install dsh-app plugins search decimal --local
```

```js
import { searchPluginMarket } from '@yuhangwu97/dsh-app-sdk/tooling'

const page = await searchPluginMarket('./index.json', 'decimal', 10)
console.log(page.indexed, page.total, page.matches)
```

The SDK uses the DSH parser on local JSON up to 32 MiB. It reads package names, translated titles and descriptions, categories and keywords. The default result limit is 20 and the maximum is 100. Each result uses the highest listed version by SemVer precedence. The reader never fetches icons, follows source links, installs dependencies or executes plugin code. Treat titles and summaries as untrusted display text.

`catalogId` appears as a non-null value only for a matching pinned npm name and version without a custom registry. It refers to the SDK catalog. Inspect the actual package before using it. If you choose a matched entry, install using its SDK ID.

```sh
npx --no-install dsh-app plugins install decimal --dry-run
npx --no-install dsh-app plugins install decimal
npx --no-install dsh-app plugins report plugins.json --markdown
# or install and register the pinned plugin in a shared config:
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust --config dsh.extensions.json
```

`--config <file>` (or `--config=<file>`) registers the installed plugin in the extension config's `plugins[]` after a successful trust install; `--dry-run --config <file>` validates the registration but writes nothing. Registration runs under the exclusive `<config>.lock` after the install and re-reads the latest config, merging entries added during the install while preserving existing keys; it fails closed on duplicate plugin ID/source/tool names (against `plugins`, `mcp` and manifest tools), invalid existing configs or reserved IDs, and a lock wait over about 2 seconds returns `INVALID_INPUT` with a retry hint (stale locks older than 30 seconds or non-regular are cleaned). Global `--json`/`--markdown` flags are stripped only before a literal `--`: `dsh-app add mcp <cmd> ... -- --json` passes `--json` to the server args, while trailing global flags before `--` still work. If the install succeeds but the config write fails, the plugin stays installed in `plugins.json` and the CLI reports `INVALID_INPUT`.

For CI artifacts (report files, SVG badge and compatibility matrix), use `dsh-plugin test|report|badge|matrix` from [`@yuhangwu97/dsh-app-plugin-kit`](plugin-kit.md); both CLIs share the same verification engine.

In a local test we read `index.json` from [dsh-plugin-catalog 2026.1212.34301](https://www.npmjs.com/package/dsh-plugin-catalog/v/2026.1212.34301). The DSH index contained 8,154 entries. Searching for `精确小数` matched `@qqiqiq/dsh-calculator@1.2.0`. The [six tested plugins](plugin-catalog.md) passed individual and combined probes. The larger market has no compatibility guarantee. The snapshot is not bundled.

## Bring a reviewed manifest

Write an SDK manifest with the exact npm name and version, expected tool inventory and a deterministic probe. Inspect the plugin, its dependencies and any prompt changes before running it. A format-1 market index cannot serve as a reviewed manifest.

```json
[
  {
    "id": "decimal",
    "package": "@qqiqiq/dsh-calculator",
    "version": "1.2.0",
    "tools": ["calculate"],
    "probe": {
      "tool": "calculate",
      "args": { "expression": "0.1+0.2", "precision": "exact" },
      "expectedText": "0.1+0.2  =  0.3"
    }
  }
]
```

```sh
npx --no-install dsh-app plugins install --manifest approved.json --dry-run
npx --no-install dsh-app plugins install --manifest approved.json
npx --no-install dsh-app plugins verify plugins.json
```

Manifest and report reads accept regular files up to 4 MiB only and never follow symlinks: a symlink, directory, missing or oversized file fails with a fixed `INVALID_INPUT`, while malformed JSON in the CLI still returns `INVALID_MANIFEST` (`readPluginReport` reports `INVALID_INPUT` `Invalid plugin report`; `PLUGIN_FILE_MAX_BYTES` is 4 MiB). The host supplies this file. Never take it from a request body or model output. Installation skips npm lifecycle scripts and preserves matching project settings, including existing probes. Review the merged `plugins.json`. A failed npm operation may have changed dependencies. Verification starts DSH and runs plugin code. Only use reviewed single-entry packages with exported package metadata. Run them in a suitably isolated host.

## Create a local plugin

```sh
npx --no-install dsh-app plugins create service-desk
npx --no-install dsh-app plugins verify dsh-plugin-service-desk/plugins.json
```

The command creates a private package with `index.js`, `package.json` and `plugins.json`. It refuses an existing directory. The sample `service_desk_reference` tool formats ticket 42 as `T-000042`. Its own manifest resolves the package through Node's self-reference mechanism. If the parent project has no directly resolvable DSH tools dependency, run `npm install --prefix dsh-plugin-service-desk --ignore-scripts` before verification.

Change the tool definition, expected inventory and probe together. The host can load this local plugin using `loadPlugins('./dsh-plugin-service-desk/plugins.json')`. Keep credentials and identity-aware operations in authorized host tools. The template does not publish packages or modify a global DSH profile.

## 中文说明

### 离线浏览插件与兼容性报告

已安装 SDK 的项目运行 `npx --no-install dsh-app plugins browse plugins.html`，在浏览器中直接打开生成的文件。可切换中英文，按工具名、包名、关键词搜索，按来源、分类、检测结果筛选。选择 SDK 内置条目后可复制指定版本的预演、安装和检测命令。浏览页面无需启动服务，不加载网络资源，也不会执行插件。

从源码仓库体验时，先安装依赖并执行 `npm run build`。确认信任示例插件后运行以下命令。**第一条会实际执行插件代码**，重定向会覆盖同名 JSON 文件。生成 HTML 时请使用新文件名。

```sh
node dist/cli.js plugins report examples/plugins.json --json > compatibility.json
node dist/cli.js plugins browse checked.html --report compatibility.json
```

可追加 `--index ./index.json` 加载市场快照。两个参数均可省略。页面仅对默认 npm 来源、包名和版本一致的市场条目合并展示 SDK 内置版本，也可用 `plugins browse directory.html --community` 生成带[社区安装和工具发现](community.md#中文说明)命令的离线市场。报告还需匹配插件 ID，否则单独列出。市场快照中的其他插件需自行审查。

页面支持最大 2 MiB 的第 1 版 JSON 报告，包括失败记录。点击检测摘要可筛选本次测试清单。“仅注册”表示只检查了工具注册，“探针通过”表示实际核对了工具返回值或上下文标记。组合结果针对整份清单。报告由用户导入，页面无法核验其真实性。检测结果只覆盖记录的版本、环境和行为，不提供安全认证。变更依赖或配置后应重新测试。分享 HTML 前请确认可公开其中的市场元数据和检测标识。

### 搜索、安装和开发

在已安装 SDK 的 npm 项目里运行文中的 `plugins discover` 命令。`discover` 使用 DSH 原生解析器读取本地 format-1 市场索引，最大 32 MiB。搜索支持包名、分类、多语言标题、描述和关键词。每个包展示索引中按 SemVer 排序最高的版本，默认最多 20 条，最多可指定 100 条。

实测社区快照 `dsh-plugin-catalog@2026.1212.34301` 的 `index.json` 可解析 8,154 条。用“精确小数”检索到 `@qqiqiq/dsh-calculator@1.2.0`。SDK 内置目录有 6 款通过单独及组合探针的插件。搜索结果中 `catalogId` 为非空值表示包名和版本匹配，仍需审查来源及实际安装包。市场数据不会自动触发下载和执行。

需要自己指定工具清单和探针时，把审核过的 npm 精确版本、工具名、探针输入和预期结果写入 `approved.json`，执行 `plugins install --manifest approved.json --dry-run` 检查计划，安装后核对项目清单并执行 `plugins verify plugins.json`。清单只能由可信宿主提供。安装跳过生命周期脚本，验证则会真正执行插件代码。

用 `plugins create service-desk` 生成独立私有包。示例把工单编号 42 格式化成 `T-000042`。修改 `index.js` 时同步修改工具声明和测试探针，再运行上面的验证命令。生成器不会覆盖已有目录，也不会发布插件。业务身份、密钥与授权逻辑应留在宿主服务。
