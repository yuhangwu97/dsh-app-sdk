# DSH 插件方法参考

想直接调用已有工具？先用 [loadApprovedPlugins](#loadapprovedplugins) 筛出获准的包，再把结果传给 [callPluginTool](#callplugintool)。想找新插件？从 [searchPluginDirectory](#searchplugindirectory) 开始，审查并固定来源后再安装。

下文使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）和 SDK 0.12.0。按[社区插件指南](community.zh-CN.md)准备两个 npm 依赖和 `plugins.json`，在同目录的 `.mjs` 文件开头导入 SDK。各段示例共用这行导入，`approved` 来自第二节。

```js
import * as sdk from '@yuhangwu97/dsh-app-sdk'
import * as runtime from '@yuhangwu97/dsh-app-sdk/runtime'
import * as tooling from '@yuhangwu97/dsh-app-sdk/tooling'
```

**执行边界**　查目录、解析本地插件都不会运行插件。探测、列工具、调用及受信安装会执行第三方代码。`trust: true` 表示宿主已完成审查。请自行限制进程能访问的文件、网络和密钥，并在每次业务调用前校验租户和用户权限。捕获 `sdk.AppError` 时按 `error.code` 处理，其他异常继续抛出。

## loadPlugins

`loadPlugins(file: string | URL): Promise<Plugin[]>`

解析本地清单的全部条目。`file` 接受文件路径或 `file:` URL，字符串相对路径从当前工作目录算起。清单是非空数组，每项指定唯一 `id`、`package`、精确 `version` 和 `tools`，可附加 `config`、`contextIncludes` 或 `probe`。

普通依赖从清单位置解析，带 `community` 的条目只查项目的 `.dsh-plugins/`。返回的 `Plugin` 包含 `id`、入口 `entry`、`tools` 和可选的 `bundle`、`config`、`contextIncludes`。此步不会安装包或运行探针。清单无效时查 `INVALID_INPUT`，包缺失或版本不符时查 `PLUGIN_CAPABILITY_MISSING`。

```js
const plugins = await runtime.loadPlugins(new URL('./plugins.json', import.meta.url))
console.log(plugins.map(p => p.id))
```

## loadApprovedPlugins

`loadApprovedPlugins(file: string | URL, options: ApprovedPluginOptions): Promise<Plugin[]>`

校验整份清单，只解析 `allow` 中已有安装的工具插件。`trust` 必须为 `true`。`allow` 是非空映射，键为 `包名@精确版本` 或带完整 40 位提交号的 `github:owner/repo[/dir]#commit`，值要列出该包的全部工具名，顺序不限。只提供上下文的插件可用 `loadPlugins` 单独加载。

缺包或缺工具报 `PLUGIN_CAPABILITY_MISSING`，插件声明了额外工具报 `UNEXPECTED_TOOL`，同一来源匹配多项报 `PLUGIN_CONFLICT`。拒绝时先核对清单和审查记录，避免自动扩大授权。

```js
const approved = await runtime.loadApprovedPlugins('./plugins.json', {
  trust: true,
  allow: { 'dsh-calc-tool@0.1.0': ['calc'] }
})
```

## loadDshPlugin

`loadDshPlugin(source: string | URL, options: DshPluginOptions & { tools: readonly string[] }): Promise<Plugin>`

直接解析单个已安装包名、本地包目录或 `.js`、`.mjs`、`.cjs` 入口。包名不带版本。`from` 控制包解析起点，默认从工作目录查找。`id` 默认从挂载声明、包名或文件名推导。`version` 用于核对精确包版本，独立脚本无法校验。`config` 可以覆盖补丁中的配置项。

`tools` 必填，列全所有工具且不能重复。仅注入上下文时传 `tools: []` 和预期标记 `contextIncludes`。返回插件描述，实际注册在 `agent.ready()` 等启动步骤核验。版本不符报 `PLUGIN_CAPABILITY_MISSING`，复杂 Cordis 补丁可能报 `INVALID_INPUT`。

```js
const calculator = await sdk.loadDshPlugin('dsh-calc-tool', {
  from: import.meta.url, version: '0.1.0', tools: ['calc']
})
```

## inspectDshPlugin

`inspectDshPlugin(source: string | URL, options?: DshPluginOptions)`

启动真实的 `sdk-minimal` 子进程，运行插件并读取实际注册结果，无需远程模型。来源与选项同 `loadDshPlugin`，省去 `tools`。超时固定为 30 秒。

Promise 返回 `profile`、`id`、`package`、`version`、`tools` 和 `contextChecked`。独立脚本的包名、版本为 `null`。缺少指定标记，或既无工具也未指定标记时，报 `PLUGIN_CAPABILITY_MISSING`。重复或无效工具名报 `UNEXPECTED_TOOL`。

```js
const info = await runtime.inspectDshPlugin('dsh-calc-tool', { version: '0.1.0' })
console.log(info.profile, info.tools)
```

## describePluginTools

`describePluginTools(plugins: readonly Plugin[], options?: PluginCallOptions): Promise<PluginToolInfo[]>`

启动传入的全部插件并检查工具和上下文，不发起工具调用。按名称排序返回 `{ name, description, inputSchema }` 数组。可传 `signal: AbortSignal` 取消，`timeoutMs` 默认 30,000，允许 1 至 2,147,483,647 的整数。取消报 `ABORTED`。实际注册与清单不符时，先单独探测变更的包。

```js
const tools = await tooling.describePluginTools(approved, { timeoutMs: 30000 })
console.log(tools.find(t => t.name === 'calc')?.inputSchema)
```

## callPluginTool

`callPluginTool(plugins: readonly Plugin[], name: string, args: Record<string, unknown>, options?: PluginCallOptions): Promise<{ tool: string, text: string }>`

在本地脚本模型中调用一个已声明的工具。`name` 是工具名，`args` 是符合输入模式的 JSON 对象，序列化后最多 64,000 字节。超时与取消同 `describePluginTools`。**传入的插件都会启动**，请只传本次需要的包。返回匹配此次调用的工具名和文本回执。

```js
const receipt = await tooling.callPluginTool(approved, 'calc', {
  expression: '1280 * 0.85'
})
console.log(receipt.text) // 1280 * 0.85 = 1088
```

| 错误码 | 处理建议 |
| --- | --- |
| `DENIED` | 检查选中插件是否声明了该工具。 |
| `INVALID_INPUT` | 对照 `inputSchema` 核对字段、类型和大小。 |
| `INVALID_OUTPUT` | 检查工具是否提供受支持的模式，并且仅返回文本。 |
| `TOOL_FAILED` | 查看工具报告的业务失败，脱敏后记录。 |
| `MISSING_RECEIPT` | 未收到唯一匹配的回执。涉及写入或取消时，先查业务状态再决定是否重试。 |

## loadProfilePlugins

`loadProfilePlugins(directory: string | URL): Promise<Plugin[]>`

传入本地 DSH 配置目录或目录的 `file:` URL，返回使用包默认配置的插件描述数组。要求 `package.json` 的 `dsh.profile.bundles` 首项为 `@deepseek-ai/dsh-sdk-minimal`，后面至少一个 [支持的包](../examples/plugins.json)。版本必须精确匹配并直接安装在该目录的 `node_modules` 中。

`cordis.yml` 和 `cordis.patch.yml` 均须存在，去除注释后内容为 `[]`。遇到 `INVALID_INPUT` 时检查依赖和补丁，有自定义设置的项目请逐项审查后显式加载。

```js
const profilePlugins = await tooling.loadProfilePlugins('./my-dsh-profile')
```

## searchPlugins

`searchPlugins(query?: string)`

同步查询 SDK 自带目录，不联网。`query` 默认为空，返回全部条目。按 ID、包名、摘要和工具名做不区分大小写的子串匹配。结果是 `{ id, package, version, tools, summary, profile }` 数组，`profile` 为 `sdk-minimal`。无匹配时返回 `[]`，可再查社区目录。

```js
console.log(tooling.searchPlugins('calc'))
```

## searchPluginDirectory

`searchPluginDirectory(query?: string, options?: PluginDirectoryOptions)`

默认读取公开的 format-1 市场索引和 GitHub 目录，在本地匹配。传入 `index` 或 `githubIndex` 后仅访问显式指定的来源。企业内网可传本地文件，远程来源支持 HTTPS 和回环地址的 HTTP。

本方法和下方两种单源搜索共用分页参数。`query` 默认空，最长 512，`limit` 默认 20，范围 1–100，`offset` 默认 0。每个来源的 `timeoutMs` 默认 20,000，可传 `signal` 取消。

Promise 返回 `indexed`（索引条数）、`total`（匹配数）、`offset`、`matches`（当前页）及 `unavailable`（失败来源）。双源都失败报 `RUNTIME_FAILED`，单源请求失败则抛出原错误。`selector` 为空的条目仅供查看。

```js
const page = await tooling.searchPluginDirectory('calc', { index: './index.json', limit: 5 })
console.log(page.total, page.unavailable, page.matches)
```

显式传入 `{ index: tooling.dshWorksIndex }` 时只查 [DSH Works 社区市场](ecosystem.zh-CN.md)。此来源的默认超时为 60 秒，解压后限制为 64 MiB。完整包名精确匹配优先，其他结果按索引提供的仓库星标 `stars` 降序排列。星标可缺失，不参与授权判断。

## searchCommunityPlugins

`searchCommunityPlugins(query?: string, options?: CommunitySearchOptions)`

仅查 format-1 市场，`index` 默认 `tooling.defaultCommunityIndex`。分页和超时同 `searchPluginDirectory`。`exact` 默认关闭，开启时必须提供非空包名。`version` 可指定精确版本，省略时优先稳定版。

Promise 返回 `{ indexed, total, offset, matches: CommunityPluginMatch[] }`。`compatible` 只反映索引里的 DSH 引擎约束。若 `selector` 为 `null`，查看 `unavailableReason`。参数无效时报 `INVALID_INPUT`。

```js
const releases = await tooling.searchCommunityPlugins('dsh-calc-tool', {
  exact: true, version: '0.1.0'
})
console.log(releases.matches)
```

## searchGithubPlugins

`searchGithubPlugins(query?: string, options?: GithubSearchOptions)`

仅查 GitHub 目录。此处用 `index` 指定来源，默认 `tooling.defaultGithubIndex`。分页、超时和取消同 `searchPluginDirectory`。Promise 返回 `{ indexed, total, offset, matches: GithubPluginMatch[] }`。显示名可能重复，应核对 `repository`。跳过 `selector` 为 `null` 的记录。`version` 为会变化的 `HEAD`，安装前预览并审查固定提交。

```js
const repos = await tooling.searchGithubPlugins('calendar', { limit: 5 })
console.log(repos.matches.map(m => [m.repository, m.selector]))
```

## searchPluginMarket

`searchPluginMarket(file: string | URL, query: string, limit?: number)`

只读本地 format-1 文件，最大 32 MiB。`query` 必填且不能全为空白，所有关键词都要匹配。`limit` 默认 20，范围 1–100。Promise 返回 `{ indexed, total, matches: MarketMatch[] }`。匹配 SDK 内置版本时 `catalogId` 有值，否则为 `null`。遇到 `INVALID_INPUT` 时检查文件格式、关键词和条数。

```js
const market = await tooling.searchPluginMarket('./index.json', 'calc', 5)
console.log(market.matches)
```

## installCommunityPlugin

`installCommunityPlugin(input: string, options?: CommunityInstallOptions)`

`input` 接受 npm 包名、精确版本或 GitHub 来源。仅传包名会查市场，精确版本默认跳过市场。`index` 仅适用于 npm 来源。`directory` 默认当前目录，可选 `id`、`config` 和 `contextIncludes`。请在独立目录体验，避免与前面的项目依赖重复登记。

- `dryRun: true` 可读取远程元数据，返回含 `selector`、`manifest` 和 `executesPlugin: false` 的计划，不写入或执行插件。
- 实际安装必须显式传 `trust: true`，否则报 `DENIED`。安装到 `.dsh-plugins/`，启动插件探测并更新 `plugins.json`。结果包含 `added`、`id`、`package`、`version`、`tools`、`contextChecked` 和固定来源。遇到 `PLUGIN_CONFLICT` 时核对已有条目。

```js
const plan = await tooling.installCommunityPlugin('dsh-calc-tool@0.1.0', {
  directory: './plugin-demo', dryRun: true
})
console.log(plan.selector, plan.manifest)
```

## restoreCommunityPlugins

`restoreCommunityPlugins(options?: Pick<CommunityInstallOptions, 'directory' | 'trust' | 'dryRun'>)`

在 `directory`（默认当前目录）读取已有 `plugins.json`，按顺序恢复带 `community` 的固定来源。普通 npm 依赖仍由项目的包管理器恢复。先用 `dryRun: true` 查看清单，审查通过后再以 `trust: true` 执行。Promise 返回 `{ plugins }`，数组项同单个安装结果。中途失败时已完成的项目会保留，先查磁盘和清单再继续。

```js
const restore = await tooling.restoreCommunityPlugins({
  directory: './plugin-demo', dryRun: true
})
console.log(restore.plugins)
```

## checkPluginBatch

`checkPluginBatch(input: readonly PluginBatchEntry[], options?: PluginBatchOptions)`

一次传入 1–100 个不重复的精确 `selector`，总计最多 4 MiB。每项可附 `config`、`contextIncludes`。验证工具时成对传 `tool` 和 `args`，另可传 `expectedText` 核对文本。`concurrency` 默认 2，可选 1–4。

`trust`、`call` 默认均关闭，返回 `dsh-batch-plan/1` 计划。开启 `trust` 后在临时项目安装并探测，额外开启 `call` 才能执行声明的调用。单独开启 `call` 报 `INVALID_INPUT`。执行结果为 `dsh-batch/1`，查看 `ok`、`summary` 及按输入顺序排列的 `results`，逐项检查 `stages` 和 `errorCode`。临时目录不限制宿主访问权限，详见[插件兼容性](plugin-compatibility.zh-CN.md)。

```js
const batch = await tooling.checkPluginBatch([{
  selector: 'dsh-calc-tool@0.1.0',
  tool: 'calc',
  args: { expression: '1280 * 0.85' },
  expectedText: '1280 * 0.85 = 1088'
}])
console.log(batch.mode, batch.ok)
```
