# Plugin kit：test、report、badge 与 matrix

[English](plugin-kit.md) · [插件兼容性报告](plugin-compatibility.zh-CN.md) · [插件 API](plugin-api.zh-CN.md) · [开发插件](plugin-development.md#中文说明) · [示例索引](../examples/README.md)

`@yuhangwu97/dsh-app-plugin-kit`（`0.12.0`，首次 npm 发布完成前暂从 GitHub Release 获取）是 `@yuhangwu97/dsh-app-sdk` 上 DSH 插件的插件作者与 CI 配套包。它提供 `dsh-plugin` CLI 和一组小型编程 API：

- **`dsh-plugin test`** 校验插件清单（或已安装的 `sdk-minimal` profile），在本地 DSH 子进程中加载每个插件，运行全部声明的探针并检查组合集合。除非全部通过，否则退出码为 `1`。
- **`dsh-plugin report`** 以 JSON 或 Markdown 打印同一引擎的 `schemaVersion: 1` 兼容性报告。
- **`dsh-plugin badge`** 根据报告渲染确定性的 shields 风格 SVG 徽章。
- **`dsh-plugin matrix`** 把一个或多个报告合并为自包含的静态 HTML 兼容性矩阵（插件 × DSH 版本 × SDK 版本）。

校验使用与核心 [`dsh-app plugins verify|report`](plugin-compatibility.zh-CN.md) 命令相同的引擎，核心命令仍留在 `@yuhangwu97/dsh-app-sdk`；plugin-kit 增加了报告文件、徽章与矩阵。`@yuhangwu97/dsh-app-sdk/tooling` 也导出校验/报告辅助函数，供应用构建自己的检查。

## 安装与要求

请与核心 SDK 以相同的精确版本安装 plugin kit：

```sh
# Install the 0.12.0 GitHub Release archive
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz
npx --no-install dsh-plugin --help
```

该包把 `@yuhangwu97/dsh-app-sdk` 声明为精确的 `0.12.0` 依赖，因此会传递安装核心 SDK。它的 tarball 包含 `dist`、`README.md` 与 `LICENSE`；导出包根（`.`）与 `./package.json`，并安装 `dsh-plugin` 二进制。

从本仓库源码检出（`main` 或发布标签）执行 `npm ci --ignore-scripts && npm run build` 可构建核心、Studio、plugin-kit（`npm run build:plugin-kit`）与员工工作台；可直接用 `node plugin-kit/dist/cli.js ...` 运行 CLI，或在本地依赖已链接后使用 `npx --no-install dsh-plugin`。在全新检出的仓库中，只有 `plugin-kit/dist/cli.js` 存在后再运行 `npm install` 才会生成 `node_modules/.bin/dsh-plugin`：如果 `npx --no-install dsh-plugin` 提示找不到可执行文件，请在首次构建后运行一次 `npm install --ignore-scripts`，或改用 `node plugin-kit/dist/cli.js`。

**Node.js 要求：** `badge` 与 `matrix` 只读取 JSON 报告，在 **Node.js 22+** 上即可运行。`test` 与 `report` 运行 DSH 支持的校验运行时（DSH 子进程、插件与探针），需要 **Node.js `^24.22.3 || >=26.13.1`** 以及随 SDK 安装的可选 `@deepseek-ai/dsh-*` 包。在 DSH 0.3 引擎范围之外的 Node 版本（Node 22、Node 24 低于 24.22.3、Node 25）上，npm 会以 `EBADENGINE` 跳过可选 DSH 包，校验无法启动；核心/宿主模式的 SDK 使用仍支持 Node.js 22+。`test --json` 打印紧凑报告 JSON（`--report` 文件为格式化 JSON）；`report` 默认打印格式化 JSON，加 `--json` 打印紧凑 JSON。两者都为单个或多个插件返回相同的完整 `schemaVersion: 1` 报告。

## 命令

```text
dsh-plugin test <manifest.json | --profile <dir>> [--json] [--report <file>]
dsh-plugin report <manifest.json | --profile <dir>> [--json | --markdown] [--output <file>]
dsh-plugin badge <report.json> [--label <text>] [--output <file>]
dsh-plugin matrix <report.json... | --dir <dir>> [--output <file>]
dsh-plugin --help
```

清单是[插件兼容性](plugin-compatibility.zh-CN.md)（以及[插件 API](plugin-api.zh-CN.md)）所述的 JSON 数组；`--profile <dir>` 则读取已安装的 `sdk-minimal` DSH profile（固定版本的计算器与时钟 bundle）。`--profile` 不接受位置参数形式的清单。清单与报告只读取普通文件且不超过 4 MiB，不跟随符号链接：符号链接、目录、缺失或超大文件返回固定 `INVALID_INPUT`；CLI 中畸形 JSON 仍返回 `INVALID_MANIFEST`，`readPluginReport` 返回 `INVALID_INPUT`（`Invalid plugin report`）。导出常量 `PLUGIN_FILE_MAX_BYTES` 为 4 MiB。

| 命令 | 输出 | 参数 | 退出码 |
| --- | --- | --- | --- |
| `test <manifest \| --profile dir>` | 默认输出人类可读摘要（每个插件一行 `PASS`/`FAIL`，外加组合行）；`--json` 输出紧凑报告 JSON。即使报告失败也会打印。 | `--json`、`--report <file>`（原子写入格式化 JSON 报告，权限 `0644`）、`--profile <dir>` | `report.ok` 为 true 时 `0`；任一独立或组合检查失败或输入无效时为 `1`。`--report` 即使失败也会写入，供 CI 上传。 |
| `report <manifest \| --profile dir>` | 默认输出格式化 JSON 报告；`--json` 输出紧凑 JSON；`--markdown` 输出 Markdown 表。未指定 `--output` 时打印到 stdout。 | `--json` 或 `--markdown`（互斥）、`--output <file>`（原子写入，`0644`）、`--profile <dir>` | `report.ok` 为 true 时 `0`；不 ok 或输入无效时为 `1`（`--output` 在设置退出码前写入）。 |
| `badge <report.json>` | 确定性 shields 风格 SVG 打印到 stdout，或用 `--output` 写入（原子写；该情况下不向 stdout 输出）。左侧文本：`--label`（默认 `dsh-app-sdk`）；右侧文本：`report.ok` 为 true 时在绿色 `#4c1` 上显示 `verified`，否则在红色 `#e05d44` 上显示 `not verified`（不含计数）。左侧灰色 `#555`；高度 `20`；文本做 XML 转义，SVG 的 `<title>`/`aria-label` 为 `<label>: <verified\|not verified>`。只有 SVG 命名空间是 URL；颜色为内联，不含脚本。 | `--label <text>`、`--output <file>` | 渲染成功 `0`；报告无效或缺失 `1`。 |
| `matrix <report.json... \| --dir dir>` | 自包含静态 HTML 打印到 stdout，或用 `--output` 写入（原子写；该情况下不向 stdout 输出）。行：`package@version` 与插件 `id`；列：`SDK <sdk> · DSH <client>`（或两者不同时的 `<client> / <runtime>`）；单元格：`PASS`/`FAIL`、非 `PASS` 时的失败错误码，以及已验证工具/上下文计数。报告中缺少某个插件的单元格显示 `—`；该环境下某列报告含 `ok: false` 时，表头标记 `combined check failed`。畸形的 `INVALID_MANIFEST` 条目从矩阵中省略，并在页脚说明中计数。仅内联 CSS——不含 `<script>`、`<link>`、字体、`http(s)://` URL 或其他外部资源；所有动态文本都做 HTML 转义；输出确定且与输入顺序无关（列按 SDK/client/runtime 排序，行按 package/version/id 排序）。 | `--dir <dir>`（读取排序后的 `*.json`，跳过不是 `schemaVersion: 1` 报告的 JSON 文件，校验其余文件；畸形报告对象会失败）、`--output <file>` | 渲染成功 `0`；未找到报告或报告无效 `1`。 |

- `badge` 与 `matrix` 是纯渲染器：它们按下文 schema 校验报告，但绝不加载插件或执行插件代码。
- `matrix` 接受位置参数报告文件和/或 `--dir`；至少需要一个报告（找不到时返回 `INVALID_INPUT`：`No plugin reports found`）。
- `--output` 与 `--report` 会创建父目录，通过临时文件写入并重命名结果（原子写，权限 `0644`）。
- `dsh-plugin --help` 或 `-h`（或无参数）打印上面的用法并退出 `0`。
- 未知命令、未知/重复参数、缺少参数值、同时给出 `--json` 与 `--markdown`，或同时给出位置参数清单与 `--profile`，都会以 `INVALID_INPUT` 失败。
- 失败时向 stderr 打印一个 JSON 对象并退出 `1`：`{"ok":false,"code":"...","message":"..."}`。错误码包括 `INVALID_INPUT`（用法、选项、无效报告/无报告）、`INVALID_MANIFEST`（无法读取或畸形的清单 JSON/schema）、`CHECK_FAILED`（回退）以及下文的检查错误码。文件系统失败会暴露 Node 错误码（例如 `ENOENT`）。不会回显原始错误详情、提示词、工具参数或输出。

## 报告 schema（`schemaVersion: 1`）

`dsh-plugin test --json`、`--report` 与 `dsh-plugin report` 返回与 `dsh-app plugins report` 相同的结构：

```json
{
  "schemaVersion": 1,
  "sdk": "0.12.0",
  "node": "v24.24.0",
  "platform": "darwin",
  "arch": "arm64",
  "client": "0.3.0-rc.4",
  "runtime": "0.3.0-rc.4",
  "nodeMinimum": ">=22",
  "dshNodeMinimum": "^24.22.3 || >=26.13.1",
  "nodeSupportsDsh": true,
  "profile": "sdk-minimal",
  "ok": true,
  "plugins": [
    {
      "index": 0,
      "id": "calculator",
      "package": "dsh-plugin-calculator",
      "version": "0.2.1",
      "ok": true,
      "code": "PASS",
      "toolCount": 4,
      "verifiedTools": ["evaluate_expression"],
      "contextChecks": 0
    }
  ],
  "combined": {
    "ok": true,
    "code": "PASS",
    "toolCount": 4,
    "verifiedTools": ["evaluate_expression"],
    "contextChecks": 0
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `schemaVersion` | 始终为 `1`。 |
| `sdk` | 校验使用的核心 `@yuhangwu97/dsh-app-sdk` 版本。 |
| `node` | Node.js 版本（例如 `v24.24.0`）。 |
| `platform`、`arch` | `process.platform` 与 `process.arch`。 |
| `client`、`runtime` | 解析到的可选 DSH 客户端与运行时版本（`@deepseek-ai/dsh-*`），两者必须一致。 |
| `nodeMinimum`、`dshNodeMinimum` | `">=22"` 与 `"^24.22.3 || >=26.13.1"`。 |
| `nodeSupportsDsh` | 当前 Node 版本能否运行 DSH 支持的运行时。 |
| `warnings` | 可选数组；当 `nodeSupportsDsh` 为 false 时出现（例如 Node.js 22 或 Node 25），说明宿主/无 DSH 模式可用，但 DSH 支持的命令需要 Node.js `^24.22.3 || >=26.13.1`。 |
| `profile` | `"sdk-minimal"`——校验运行时 profile。 |
| `ok` | `combined.ok` **且** 每个 `plugins[]` 行的 `ok` 都为 true。 |
| `plugins[]` | 按清单顺序，`index` 从 0 开始。有效行包含 `id`、`package`、`version`、`ok`、`code`；成功时还包含 `toolCount`、`verifiedTools`（声明探针工具中产生预期文本的工具）与 `contextChecks`（到达模型请求的声明 `contextIncludes` 标记）。失败的检查行只包含 `ok: false` 与 `code`（不含计数或工具列表）。畸形条目报告为 `{ "index": n, "ok": false, "code": "INVALID_MANIFEST" }`；有效行仍会检查，组合检查变为 `SKIPPED_INVALID_MANIFEST`。 |
| `combined` | 一起加载完整请求集合的结果：`{ ok, code, toolCount?, verifiedTools?, contextChecks? }`。跨插件的重复工具名只在这里失败（`INVALID_INPUT`）。 |

检查/错误 `code` 值：

| 错误码 | 含义 |
| --- | --- |
| `PASS` | 独立或组合检查成功。 |
| `INVALID_MANIFEST` | 该行畸形；修复指定索引的条目。在 `combined` 中，畸形清单导致无法测试完整集合（`combined.code` 为 `SKIPPED_INVALID_MANIFEST`）。 |
| `INVALID_INPUT` | 重复 ID、重复工具名、未声明的探针工具或组合集合冲突。 |
| `PLUGIN_CAPABILITY_MISSING` | 包未按精确版本安装、缺少导出的入口、缺少预期工具或缺少上下文标记。 |
| `UNEXPECTED_TOOL` | 声明的工具与插件实际注册的工具不一致。 |
| `MISSING_RECEIPT` | 探针已运行，但未为声明的工具产生精确的 `expectedText`。 |
| `CHECK_FAILED` | 校验失败，但没有更具体的 SDK 错误。 |

报告只包含声明的标识符（`id`、`package`、`version`、已验证工具名）、固定错误码、计数和环境版本。不包含配置值、探针参数、期望/实际文本、文件路径或原始错误消息。在团队外部分享报告前请审核标识符；一次通过只适用于所记录的环境、清单固定版本和已测试的探针。

## CI 使用

典型的插件作者或 CI 工作流（Node.js `^24.22.3 || >=26.13.1` 运行器，且安装可选 DSH 包，因此不要使用 `--omit=optional` 或 Node.js 22）：

```yaml
- run: npm ci --ignore-scripts
- run: npm run build   # if the project builds the SDK/plugin from source

# 1. Verify the manifest (or --profile "$DSH_HOME/profiles/sdk-minimal") and keep the report.
- run: npx --no-install dsh-plugin test ./plugins.json --json --report reports/compat.json

# 2. Readable summary, badge and matrix artifacts.
- run: npx --no-install dsh-plugin report ./plugins.json --markdown --output reports/compat.md
- run: npx --no-install dsh-plugin badge reports/compat.json --label my-plugin --output reports/badge.svg
- run: npx --no-install dsh-plugin matrix --dir reports --output reports/matrix.html

- uses: actions/upload-artifact@v4
  with:
    name: plugin-compatibility
    path: reports/
```

- 任一独立或组合检查失败时 `dsh-plugin test` 退出码为 `1`，默认会使任务失败；`--report` 仍会被写入，供上传排查。若想让任务保持绿色并稍后检查报告，可追加 `|| true` 并检查上传 JSON 中的 `ok`。
- 要比较多个环境（例如不同 DSH 版本），把每个环境的报告写入单独文件（例如 `reports/dsh-0.2.2.json`），并将它们全部传给 `matrix --dir reports`；每个报告会成为一列，按 `sdk`、`client` 与 `runtime` 版本标注。
- `--profile <dir>` 读取预装的 `sdk-minimal` DSH profile，而不是清单。在 CI 中，用 DSH CLI 和固定版本的 `dsh-plugin-calculator@0.2.1` / `dsh-message-datetime@0.1.3` bundle 创建该 profile，如[插件目录](plugin-catalog.md)所示。
- `dsh-plugin test`/`report` 会执行插件代码；请在容器或隔离 CI 任务中运行，不提供生产密钥，并先审查插件源码与清单（见[信任与安全](#信任与安全)）。

## 演示

[`examples/plugin-kit/`](../examples/plugin-kit/README.md) 包含两个社区插件演示及其生成的制品：

| 文件 | 内容 |
| --- | --- |
| [`calculator.json`](../examples/plugin-kit/calculator.json) | `dsh-plugin-calculator@0.2.1` 的清单条目（四个工具；探针 `evaluate_expression` 使用 `17*23`，期望 `17*23 = 391`）。 |
| [`clock.json`](../examples/plugin-kit/clock.json) | `dsh-message-datetime@0.1.3` 的清单条目（仅上下文插件；`contextIncludes: "Current time:"`、`config.timeZone: "Asia/Singapore"`）。 |
| [`reports/calculator.json`](../examples/plugin-kit/reports/calculator.json)、[`reports/clock.json`](../examples/plugin-kit/reports/clock.json) | 生成的 `schemaVersion: 1` 报告（`ok: true`、`PASS`）。 |
| [`badges/calculator.svg`](../examples/plugin-kit/badges/calculator.svg)、[`badges/clock.svg`](../examples/plugin-kit/badges/clock.svg) | 生成的 SVG 徽章（默认 `dsh-app-sdk` 标签、`verified`）。 |
| [`matrix.html`](../examples/plugin-kit/matrix.html) | 生成的两种插件的自包含 HTML 矩阵，适用于 SDK `0.12.0` 与 DSH `0.3.0-rc.4`。 |

在仓库根目录执行 `npm install --ignore-scripts && npm run build` 后重新生成（需要 Node.js `^24.22.3 || >=26.13.1` 以及已安装的 DSH 可选依赖）：

```sh
npx --no-install dsh-plugin test examples/plugin-kit/calculator.json
npx --no-install dsh-plugin test examples/plugin-kit/clock.json
npx --no-install dsh-plugin report examples/plugin-kit/calculator.json --output examples/plugin-kit/reports/calculator.json
npx --no-install dsh-plugin report examples/plugin-kit/clock.json --output examples/plugin-kit/reports/clock.json
npx --no-install dsh-plugin badge examples/plugin-kit/reports/calculator.json --output examples/plugin-kit/badges/calculator.svg
npx --no-install dsh-plugin badge examples/plugin-kit/reports/clock.json --output examples/plugin-kit/badges/clock.svg
npx --no-install dsh-plugin matrix --dir examples/plugin-kit/reports --output examples/plugin-kit/matrix.html
```

从源码检出也可以直接调用 `node plugin-kit/dist/cli.js ...`。[`examples/plugin-kit/README.md`](../examples/plugin-kit/README.md) 列出相同命令与交互方式。

报告嵌入当前环境（`node`、`platform`、`arch`、`client`、`runtime`），因此在不同机器上重新生成会改变这些字段（以及矩阵列标签），即使检查通过也一样。给 `badge` 传 `--label` 可使用插件专属左侧标签；仓库内的演示徽章使用默认 `dsh-app-sdk` 标签。

## 编程 API

从 `@yuhangwu97/dsh-app-plugin-kit` 导入：

```js
import {
  runTests, makeReport, renderBadgeSvg, renderMatrixHtml,
  readPluginReport, parsePluginReport, pluginReportMarkdown,
} from '@yuhangwu97/dsh-app-plugin-kit'

const report = await runTests('examples/plugin-kit/calculator.json')
const report2 = await makeReport({ profile: './some-sdk-minimal-profile' })
const svg = renderBadgeSvg(report, { label: 'dsh-plugin-calculator' })
const html = renderMatrixHtml([report, await readPluginReport('reports/clock.json')])
```

- `runTests(source, { environment? })`（别名 `makeReport`）：`source` 为清单路径/`URL`、`{ manifest }` 或 `{ profile }`；解析清单或 `sdk-minimal` profile，通过核心 SDK 运行探针并返回 `PluginReport`。`environment` 覆盖记录的环境（默认为已安装的 SDK/DSH 版本）。第三方插件代码在 DSH 子进程中执行。
- `renderBadgeSvg(report, { label? })` 与 `renderMatrixHtml(reports, { title? })`：纯确定性渲染器；先校验每个报告，输入无效时抛出 `INVALID_INPUT`。
- 从核心 `/tooling` 重新导出：`parsePluginReport`、`pluginEnvironment`、`pluginReport`、`pluginReportMarkdown`、`readPluginReport`、`verifyPluginEntries`、`verifyPluginManifest`、`PLUGIN_FILE_MAX_BYTES`，以及类型 `PluginCheck`、`PluginCheckRow`、`PluginEnvironment`、`PluginReport`、`PluginReportRow`、`PluginVerifyResult`。

核心 `@yuhangwu97/dsh-app-sdk/tooling` 直接导出相同的校验/报告辅助函数，因此只需要 `verifyPluginManifest`、`verifyPluginEntries`、`checkPluginEntries`、`pluginReport`、`pluginReportMarkdown`、`pluginEnvironment`、`nodeSupport`、`nodeSupportsDsh`、`resolvePluginManifestInput`、`resolvePluginReportInput`、`parsePluginReport` 或 `readPluginReport` 的应用与自定义 CI 脚本可跳过 plugin-kit。

## 与 `dsh-app plugins verify|report` 的区别

| 需要 | 使用 |
| --- | --- |
| 在应用项目中校验插件（无需额外包） | 使用核心 CLI 的 `dsh-app plugins verify <manifest\|--profile dir>` 与 `dsh-app plugins report <manifest\|--profile dir> [--json\|--markdown]`。现有输出与 `schemaVersion: 1` 报告结构不变；`dsh-app plugins verify` 执行单个组合检查，`dsh-app plugins report` 增加逐插件独立行。 |
| 插件作者、CI 制品、徽章与矩阵 | 使用 `@yuhangwu97/dsh-app-plugin-kit` 的 `dsh-plugin test|report|badge|matrix`。 |

- **同一引擎、同一 schema：** plugin-kit 复用核心校验引擎、`pluginReport` 构建器与 Markdown 格式化器；`dsh-plugin test` 对应 `dsh-app plugins verify` 加上可选的 JSON 报告文件，`dsh-plugin report` 对应 `dsh-app plugins report` 加上 `--output <file>`。
- **plugin-kit 增加的能力：** 原子 `--report`/`--output` 文件（权限 `0644`，创建父目录）、紧凑 `--json` 与默认格式化 JSON 的区分、`badge` SVG 与 `matrix` HTML 渲染，以及 `runTests`/`makeReport`/`renderBadgeSvg`/`renderMatrixHtml` 编程 API。
- **核心 `dsh-app` 不包含：** `badge` 与 `matrix`；核心 `dsh-app plugins verify|report` 保持现有命令，不依赖 plugin-kit。核心 `/tooling` 导出无需安装 plugin-kit 即可使用；plugin-kit 依赖相同的精确核心版本，因此两者始终运行同一引擎。
- **信任模型：** 相同——两者都在 DSH 子进程中执行第三方插件代码，都是校验工具，不是沙箱。

## 信任与安全

- **校验会运行第三方代码。** `dsh-plugin test`/`report` 启动本地 DSH 子进程，加载每个声明的插件并运行其探针（每个插件可能启动多次，独立一次、组合一次）。插件以 DSH 子进程的 OS 权限运行，并可能自行发起网络请求。运行前请审查插件源码与清单；在容器或隔离 CI 任务中运行，不提供生产密钥并限制网络出口。`--ignore-scripts` 禁用 npm 生命周期脚本，但不会沙箱化插件运行时代码。
- **凭据隔离，而非沙箱。** SDK 不向 DSH 子进程提供模型密钥和宿主凭据，并使用本地脚本模型运行探针，但恶意插件仍可访问其子进程可用的文件、套接字与 OS 资源。`dsh-plugin` 是面向插件作者与 CI 的兼容性检查——它不认证插件安全，也不替代[部署隔离](isolation-check.md)。
- **清单与报告卫生。** 清单条目在加载插件前经过严格审阅与解析；声明了未提供的工具或上下文标记的插件会失败关闭。报告只包含声明的标识符、已验证工具名、固定错误码、计数与环境版本——绝不含提示词、探针参数/输出、路径或原始错误——但包名与 ID 可见；发布报告前请审查。
- **徽章与矩阵是惰性的。** `badge` 与 `matrix` 只读取并校验报告 JSON；绝不加载或执行插件代码。它们的输出确定、自包含且已转义（SVG 做 XML 转义，矩阵做 HTML 转义），不含脚本、链接或外部资源。
- **通过的含义。** `ok: true` 表示每个清单条目及组合集合在记录的 SDK、DSH 与 Node 环境中通过了声明的探针/上下文标记。它只覆盖已测试的能力与固定版本；更改插件版本、DSH 版本或清单后请重新校验。
