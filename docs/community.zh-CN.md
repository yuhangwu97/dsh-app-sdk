# 接入 DSH 社区插件

[复用 DSH 生态方案](ecosystem.zh-CN.md) · 项目技能、任务清单、热门插件与工作台用量

用现成的计算器算出 **1,280 元打八五折后是 1,088 元**，再把计算器接入报销助手。整个示例使用本地脚本模型，无需提供 DeepSeek 密钥。

## 选择安装方式

如果项目已有插件依赖，从第一行开始。**同一个插件只选一种安装方式**，重复登记同名包或工具会产生冲突。

| 你的项目 | 从哪里开始 | 交付时保留 |
| --- | --- | --- |
| 用 npm 管理依赖，希望复用锁文件 | [复用项目中的 npm 插件](#复用项目中的-npm-插件) | `package.json`、锁文件、`plugins.json` |
| 想先试一个社区插件，不改应用依赖 | [单独安装社区插件](#单独安装社区插件) | 含 `community` 的 `plugins.json` |
| 插件只在 GitHub 发布 | [从 GitHub 安装](#从-github-安装) | 含完整提交号的 `plugins.json` |
| 项目已有可用清单，只想授权部分插件 | [从共享清单中只加载已批准的包](#从共享清单中只加载已批准的包) | 清单、安装依据和服务端授权配置 |

**先准备环境。** 下文使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）、npm 和 Bash。已有 [企业工作空间](quickstart.zh-CN.md)的开发者在安装过依赖的项目根目录操作即可。新项目在空目录执行以下两行。

```bash
npm init -y
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
```

如需离线归档与校验清单，请查看[安装与分发说明](distribution.md#中文说明)（早期历史预览包 `0.1.0-dev.11` 缺少下文的 `loadApprovedPlugins` 和新版包解析逻辑）。

## 复用项目中的 npm 插件

### 1. 安装指定版本

先审查[计算器](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)和[字数统计](https://www.npmjs.com/package/dsh-text-count/v/1.0.1)的源码、依赖和许可证。已有这两个版本时跳过安装。项目已固定其他版本时，应先确认升级影响。

```bash
npm install --save-exact --ignore-scripts dsh-calc-tool@0.1.0 dsh-text-count@1.0.1
```

### 2. 声明工具清单

在 `package.json` 旁创建 `plugins.json`，写入以下内容。已有清单时只合并缺少的条目，保留原有配置。

```json
[
  {
    "id": "dsh-calc-tool",
    "package": "dsh-calc-tool",
    "version": "0.1.0",
    "tools": ["calc"]
  },
  {
    "id": "text-count",
    "package": "dsh-text-count",
    "version": "1.0.1",
    "tools": ["count_text"]
  }
]
```

- `id` 是插件在当前运行时的唯一标识。`package` 和 `version` 必须与磁盘上的包一致，版本不接受 `^` 或 `latest`。
- `tools` 列出该插件注册的全部工具名。调用时用 `calc`，安装时用 `dsh-calc-tool`。不同插件不能声明同名工具。
- 这里省略 `community`。SDK 从清单所在位置解析应用依赖，即使插件没有公开 `./package.json` 也可以读取包元数据。

### 3. 确认 SDK 能找到两个入口

```bash
npx --no-install dsh-app plugins list --json
```

结果中应有 `dsh-calc-tool@0.1.0` 和 `dsh-text-count@1.0.1`，两项的 `resolved` 都为 `true`。这一步只核对本地解析，不执行插件。若为 `false`，先看[常见问题](#常见问题)。

### 4. 查看注册结果并直接调用

**以下命令会执行第三方代码。** 请在不含客户数据和凭据、限制文件及网络访问的工作进程中运行。`--ignore-scripts` 只能禁用安装脚本。特别注意 `count_text` 还接受文件路径，示例只传入文本。

```bash
npx --no-install dsh-app plugins tools --manifest plugins.json
npx --no-install dsh-app plugins call calc '{"expression":"1280 * 0.85"}'
npx --no-install dsh-app plugins call count_text '{"text":"企业应用 DeepSeek Harness"}'
```

| 操作 | 如何判断成功 |
| --- | --- |
| `tools` | 看到 `calc` 和 `count_text`，以及各自的 `inputSchema`。此命令会启动清单中的插件。 |
| `call calc` | `text` 是 `1280 * 0.85 = 1088` |
| `call count_text` | `text` 包含 `wordCount=6`，即 4 个汉字加 2 个英文词 |

CLI 直接调用时只启动声明目标工具的插件。默认读取当前目录的 `plugins.json`，超时为 30 秒。遇到 shell 引号或转义问题，把 `{"expression":"1280 * 0.85"}` 保存为 UTF-8 的 `args.json`，改用以下命令。

```bash
npx --no-install dsh-app plugins call calc --file args.json --manifest plugins.json --timeout 30000
```

## 从共享清单中只加载已批准的包

假设报销助手与内容团队共享上面的清单。报销助手只需要计算器。将下面代码保存为清单旁的 `expense.mjs`，在已审查的环境中运行 `node expense.mjs`。

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'
import { loadApprovedPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const plugins = await loadApprovedPlugins(new URL('./plugins.json', import.meta.url), {
  trust: true,
  allow: { 'dsh-calc-tool@0.1.0': ['calc'] },
})

const receipt = await callPluginTool(plugins, 'calc', { expression: '1280 * 0.85' })
console.log(receipt.text)

export function expenseAssistant(model) {
  return createAgent({ model, plugins })
}
```

应输出 `1280 * 0.85 = 1088`。服务启动时只需保留加载配置和工厂函数，把示例调用移到业务授权通过后的处理逻辑。接入真实模型后，模型调用可能产生费用。

- **选择包。** 加载器校验整份清单，只解析获批且已安装的包。本例无需在报销工作进程安装字数统计插件。GitHub 包的键使用 `community` 中带完整提交号的值。
- **核准工具。** 每个获批包必须列出全部工具，顺序不限。不能靠删掉某个名称来裁剪多工具插件。若有不允许的工具，先不加载整个包。只有上下文的扩展另用 `loadPlugins`。
- **区分信任与权限。** 加载器不下载或启动插件。`callPluginTool`、`agent.ready()` 和 `agent.run()` 会执行插件代码。服务端控制清单、配置和允许列表，逐次验证用户、租户和业务对象，禁止由请求指定安装来源、任意工具名或清单路径。

使用企业模板时，现成的 [business.mjs](../examples/templates/business.mjs) 已写好计算器允许列表。把清单放在 `app.mjs` 旁，按[工作空间配置](../examples/templates/enterprise.md)在服务端开启在线模型和 `DSH_TRUST_CALC=1` 后重启。工具页显示已启用，实际执行要看 `/v1/run` 的 `executedTools` 和 `receipts`。

## 单独安装社区插件

如果已经按前文通过 npm 登记了计算器，请跳过本节。以下方式适合在另一个已安装 SDK 的项目中试用。先搜索和预演。

```bash
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

预演应返回固定版本及 `executesPlugin: false`。它不写入清单，也不能证明工具能运行。审查代码后，在受限工作进程中执行以下命令。

```bash
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins call calc '{"expression":"1280 * 0.85"}'
```

SDK 在 `.dsh-plugins/` 下按来源单独安装依赖，启动 DSH 发现工具，自动把来源写入 `plugins.json` 的 `community` 字段。应用依赖文件保持原样。单独的安装目录仍共享工作进程权限，需要额外限制文件与网络访问。

### 从 GitHub 安装

```bash
npx --no-install dsh-app plugins search dsh-units --github
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units --dry-run
```

默认分支的结果会变化。审核预演返回的完整提交号和子目录，再固定安装来源。以下命令使用[示例提交](https://github.com/TYEclipse/dsh-units/tree/c2ddd12d56e3bc027eb72cb0e166f86e4417962b)，请先审查这个具体版本。

```bash
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units#c2ddd12d56e3bc027eb72cb0e166f86e4417962b --trust
npx --no-install dsh-app plugins call convert_unit '{"value":2,"from":"km","to":"m"}'
```

换算结果应包含 `2000 m`。插件需要可用的编译产物。依赖桌面界面、工作区构建或自定义服务的插件请查阅[原生 DSH 接入](dsh.md#中文说明)。

### 从哪里找插件

| 目标 | 运行命令 |
| --- | --- |
| 搜索社区并检查不可用来源 | `npx --no-install dsh-app plugins search calendar --json` |
| 只查内置插件 | `npx --no-install dsh-app plugins search calendar --local` |
| 只查内网索引 | `npx --no-install dsh-app plugins search calendar --index ./index.json` |

搜索结果为空时先查看 `unavailable`。`selector` 为空的项目仅供浏览。自定义索引限制搜索来源，安装时也应传入 `--index` 核对版本，另行设置 npm 镜像和网络出口策略。

## 项目接入和部署

**应用依赖**随项目锁文件交付，在新环境使用 `npm ci --ignore-scripts` 恢复。**带 `community` 的条目**只从专用目录加载，缺包时不会回退到应用依赖。换机器后先审查清单和来源，再分步恢复。

```bash
npx --no-install dsh-app plugins restore --dry-run
```

确认版本后才执行以下命令。恢复会启动插件，逐项核对工具清单。前面已成功的条目会在后续失败时保留。固定顶层版本仍可能遇到间接依赖变化。

```bash
npx --no-install dsh-app plugins restore --trust
npx --no-install dsh-app plugins list --json
```

### 批量检测插件兼容性

[下载批量检测项目](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/#batch)或查看[清单样例](../examples/plugin-batch.json)。批量清单用 `selector` 指定每个来源，和运行时的 `plugins.json` 分开保管。

- 默认预演只校验版本和参数，输出 `dsh-batch-plan/1`。
- `--trust` 会安装并发现工具。`--call` 会额外调用工具，只使用已审查、无副作用的输入。
- 需要逐条核对返回值时，给每项填写 `expectedText`，检查 `report.ok` 和 `report.summary.matched === report.summary.total`。详见[兼容性报告](plugin-compatibility.md)。

## 常见问题

| 现象 | 先检查什么 |
| --- | --- |
| `resolved: false` | 确认当前目录有正确的清单。对照 `community` 字段选择应用依赖或专用目录，核对精确版本、入口和平台。 |
| `PLUGIN_CONFLICT` | 检查同一个包是否重复登记，或安装时与已有配置冲突。需要共存多个版本时分开项目。 |
| `INVALID_INPUT` | 确认清单是 JSON 数组、工具名不重复、调用参数是 JSON 对象，且符合 `inputSchema`。 |
| `DENIED` | 直接调用时检查工具名是否在清单中。安装或恢复时检查是否完成审查并明确选择预演或信任。 |
| `PLUGIN_CAPABILITY_MISSING` 或 `UNEXPECTED_TOOL` | 对照精确版本、允许列表、清单和运行时注册的完整工具集合。发现陌生工具时暂停使用并重新审查。 |
| `ABORTED` 或 `MISSING_RECEIPT` | 超时或缺少回执时，外部写入可能已经生效。先查询原业务记录，避免重复操作。 |
