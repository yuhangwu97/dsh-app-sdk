# Discover, test and create plugins

[中文说明](#中文说明) · [Tested catalog](plugin-catalog.md) · [Compatibility reports](plugin-compatibility.md)

Run the commands below in an npm project with the [SDK installed](node-api.md#use-it-in-an-existing-service). The SDK ships a small catalog of pinned plugins. To explore further, you can query a local DSH format-1 market index. The two lists have different purposes.

## Search a market snapshot

```sh
npx --no-install dsh-app plugins discover ./index.json decimal --json
npx --no-install dsh-app plugins search decimal
```

```js
import { searchPluginMarket } from '@yuhangwu97/dsh-app-sdk'

const page = await searchPluginMarket('./index.json', 'decimal', 10)
console.log(page.indexed, page.total, page.matches)
```

The SDK uses the DSH parser on local JSON up to 32 MiB. It reads package names, translated titles and descriptions, categories and keywords. The default result limit is 20 and the maximum is 100. Each result uses the highest listed version by SemVer precedence. The reader never fetches icons, follows source links, installs dependencies or executes plugin code. Treat titles and summaries as untrusted display text.

`catalogId` appears as a non-null value only for a matching pinned npm name and version without a custom registry. It refers to the SDK catalog. Inspect the actual package before using it. If you choose a matched entry, install using its SDK ID.

```sh
npx --no-install dsh-app plugins install decimal --dry-run
npx --no-install dsh-app plugins install decimal
npx --no-install dsh-app plugins report plugins.json --markdown
```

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

The host supplies this file. Never take it from a request body or model output. Installation skips npm lifecycle scripts and preserves matching project settings, including existing probes. Review the merged `plugins.json`. A failed npm operation may have changed dependencies. Verification starts DSH and runs plugin code. Only use reviewed single-entry packages with exported package metadata. Run them in a suitably isolated host.

## Create a local plugin

```sh
npx --no-install dsh-app plugins create service-desk
npx --no-install dsh-app plugins verify dsh-plugin-service-desk/plugins.json
```

The command creates a private package with `index.js`, `package.json` and `plugins.json`. It refuses an existing directory. The sample `service_desk_reference` tool formats ticket 42 as `T-000042`. Its own manifest resolves the package through Node's self-reference mechanism. If the parent project has no directly resolvable DSH tools dependency, run `npm install --prefix dsh-plugin-service-desk --ignore-scripts` before verification.

Change the tool definition, expected inventory and probe together. The host can load this local plugin using `loadPlugins('./dsh-plugin-service-desk/plugins.json')`. Keep credentials and identity-aware operations in authorized host tools. The template does not publish packages or modify a global DSH profile.

## 中文说明

在已安装 SDK 的 npm 项目里运行文首命令。`discover` 使用 DSH 原生解析器读取本地 format-1 市场索引，最大 32 MiB。搜索支持包名、分类、多语言标题、描述和关键词。每个包展示索引中按 SemVer 排序最高的版本，默认最多 20 条，最多可指定 100 条。

实测社区快照 `dsh-plugin-catalog@2026.1212.34301` 的 `index.json` 可解析 8,154 条。用“精确小数”检索到 `@qqiqiq/dsh-calculator@1.2.0`。SDK 内置目录有 6 款通过单独及组合探针的插件。搜索结果中 `catalogId` 为非空值表示包名和版本匹配，仍需审查来源及实际安装包。市场数据不会自动触发下载和执行。

接入目录外的插件时，把审核过的 npm 精确版本、工具名、探针输入和预期结果写入 `approved.json`，执行 `plugins install --manifest approved.json --dry-run` 检查计划，安装后核对项目清单并执行 `plugins verify plugins.json`。清单只能由可信宿主提供。安装跳过生命周期脚本，验证则会真正执行插件代码。

用 `plugins create service-desk` 生成独立私有包。示例把工单编号 42 格式化成 `T-000042`。修改 `index.js` 时同步修改工具声明和测试探针，再运行上面的验证命令。生成器不会覆盖已有目录，也不会发布插件。业务身份、密钥与授权逻辑应留在宿主服务。
