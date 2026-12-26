# 检查 DSH 插件兼容性

两个插件单独能用，放进同一个 Agent 仍可能出现工具名冲突。`plugins report` 会按清单顺序逐项检查，再把整份清单加载到同一个 DSH 运行时。先看组合检查是否通过，再确认哪些工具真正执行过。

## 复用已安装的 npm 插件

准备 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）和 `0.14.0` SDK（启用 DSH 插件需同时安装 `@yuhangwu97/dsh-app-runtime-dsh@0.14.0`）。按[社区插件接入](community.zh-CN.md#复用项目中的-npm-插件)将指定版本的计算器和字数统计工具装进应用，并把[两个插件的清单](../examples/installed-plugins.json)保存为 `plugins.json`。已有清单时合并条目，不要覆盖业务配置。

在清单所在目录运行以下命令。它只检查元数据和入口，不启动插件。

```sh
npx --no-install dsh-app plugins list --json
```

确认每项 `resolved` 均为 `true`。如果有失败，先区分包的安装位置。

| 清单写法 | SDK 到哪里找插件 |
| --- | --- |
| 未填写 `community` | 从清单所在位置解析项目依赖，核对包名、精确版本、DSH 兼容要求及平台。支持隐藏 `./package.json` 的包，优先选择 ESM 导入入口。 |
| 填写 `community` | 仅使用 `.dsh-plugins/` 中对应来源的安装目录。参见[恢复社区插件](community.zh-CN.md#项目接入和部署)。 |

应用依赖需要已编译的 JavaScript 入口，元数据、补丁和入口都应留在包目录内。单个 Cordis 补丁可以是路径或仅含一个路径的数组，只能挂载包自身。清单中的 `config` 按键覆盖补丁默认值。多补丁、多挂载或变更服务的扩展请查看[原生 DSH 接入](dsh.md#中文说明)。

## 为关键工具添加回执检查

清单的 `tools` 声明注册时应看到的完整工具列表。要验证调用结果，在对应插件条目中增加 `probe`。下面是计算器的完整条目，替换原数组中的计算器对象即可。

```json
{
  "id": "dsh-calc-tool",
  "package": "dsh-calc-tool",
  "version": "0.1.0",
  "tools": ["calc"],
  "probe": {
    "tool": "calc",
    "args": { "expression": "1280 * 0.85" },
    "expectedText": "1280 * 0.85 = 1088"
  }
}
```

- 每个插件可配置一个探针。`tool` 必须出现在这一项的 `tools` 中。检查按调用编号匹配工具回执，`expectedText` 要与回执文本完全一致，包括空格和换行。
- 其他未设探针的工具只检查注册。只提供上下文的插件使用 `tools: []` 和可辨认的 `contextIncludes` 标记，参见[时钟示例](../examples/plugins.json)。
- `id` 和工具名在整份清单内分别唯一。`business-tools`、`app-llm-pi-ai` 是 SDK 保留的插件标识。

**探针可能执行两次。** 单项检查和组合检查各可执行一次。请先审查插件代码、配置、依赖和输入，在没有生产凭据和客户数据的受限工作进程中运行。只使用可重复、无副作用的操作。字数插件还支持读取文件路径，示例仅传入文本。

## 生成报告

在已安装 SDK 的应用项目中，选择一种输出格式。JSON 适合存档，Markdown 适合人工阅读。每条命令都会执行完整检查，只需运行其中一条。

```sh
npx --no-install dsh-app plugins report ./plugins.json --json > compatibility.json
```

```sh
npx --no-install dsh-app plugins report ./plugins.json --markdown
```

从源码仓库体验时，审查[仓库清单](../examples/plugins.json)后在仓库根目录运行以下命令。这个示例使用另一个计算器包和时钟插件，预期回执是 `17*23 = 391`。本地脚本模型不需要 API 密钥。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js plugins report examples/plugins.json --markdown
```

如果只需组合检查，使用 `npx --no-install dsh-app plugins verify ./plugins.json`。如果要从多个 npm 或 GitHub 来源逐个安装再调用，请看[批量检测](community.zh-CN.md#批量检测插件兼容性)。

## 读懂结果

清单与报告只读取普通文件且不超过 4 MiB，不跟随符号链接：符号链接、目录、缺失或超大文件返回固定 `INVALID_INPUT`（不带路径的标签），CLI 中畸形 JSON 仍返回 `INVALID_MANIFEST`；`readPluginReport` 返回 `INVALID_INPUT`（`Invalid plugin report`）。退出码为 0 表示单项与组合检查全部通过。退出码为 1 时，先看是否有报告。某个插件失败时，报告仍写入标准输出。文件不可读、JSON 无法解析、空数组或 DSH 客户端与运行时版本不一致时，启动错误写入标准错误，重定向生成的文件可能为空。

| JSON 字段 | 判断方法 |
| --- | --- |
| `ok`、`combined.ok` | 前者要求所有单项和组合均通过。单项全通过但组合失败时，优先排查重名与插件间相互影响。组合检查不会枚举所有子集。 |
| `plugins[].index`、`version` | 数组顺序与清单一致，索引从 0 开始。版本为清单要求的版本，只有完全匹配才通过。 |
| `toolCount`、`verifiedTools` | 分别是可见工具数量和通过探针核对的工具名。上例只给计算器加探针时，两个工具全部注册成功后，组合结果应为 `toolCount: 2`、`verifiedTools: ["calc"]`。 |
| `contextChecks` | 核对过上下文标记的插件数量。 |

报告格式为 `schemaVersion: 1`，记录 SDK、DSH 客户端与运行时版本、配置档、Node.js 版本、操作系统和架构。报告省略配置值、探针参数、预期值、实际回执、文件路径和原始异常。分享前仍要审查包名、插件标识和工具名。结果只覆盖记录中的环境和已核验能力，不能替代代码审查。

## 按错误码定位

| 错误码 | 处理方式 |
| --- | --- |
| `INVALID_MANIFEST` | 按 `index` 检查字段格式。其他格式正确的条目仍会单独检查。 |
| `SKIPPED_INVALID_MANIFEST` | 某个条目格式不合法，组合检查未执行。先修复该条目。 |
| `INVALID_INPUT` | 检查重复标识、重名工具和未在 `tools` 声明的探针。 |
| `PLUGIN_CAPABILITY_MISSING` | 对照安装目录、精确版本、入口、工具清单和上下文标记。 |
| `UNEXPECTED_TOOL` | 实际注册超出声明范围。先复核版本和源码，再决定是否允许新增工具。 |
| `MISSING_RECEIPT` | 核对指定参数下的工具原始回执及空格、换行，不能只比对模型最终回答。 |

## 服务启动时复用清单

把以下代码保存为清单旁的 `startup.mjs`。仅当应用需要并获准使用整份清单时才用 `loadPlugins`。多服务共享清单时，使用[按服务选择获批插件](community.zh-CN.md#从共享清单中只加载已批准的包)的方式。

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
const agent = createAgent({ plugins })
console.log(await agent.ready())
```

`loadPlugins` 不安装依赖、执行插件或运行清单探针。加载失败时不会返回部分插件。调用 `ready()` 会启动 DSH、执行插件代码并检查注册。清单路径和配置由服务端控制，不能交给最终用户或模型指定。
