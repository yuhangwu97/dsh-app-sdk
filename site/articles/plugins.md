配送系统记录了 2 公里，工单却要求填写米数。用一个单位换算插件，看看 SDK 如何找到可执行的代码、识别工具，再核对返回的 2,000 米。

## 从市场下载一个示例项目

从[插件市场](https://yuhangwu97.github.io/dsh-app-sdk/preview/plugins/)选择有安装来源的条目，再[生成示例项目](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/)。可选 Go、Python 和 Node.js。各语言客户端通过标准输入输出与本机的 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）进程通信，无需 HTTP 网关或模型密钥。

1. 解压并审查插件来源、依赖、权限及参数。固定版本的样例可以执行 `npm run quickstart -- --trust --call`，自动安装依赖并执行第三方代码。只想发现工具时，去掉 `--call`。
2. 需要分步预演时，运行 `npm ci --ignore-scripts` 和 `npm run preview`。若 GitHub 来源未固定提交，在 `npm run verify -- --trust SHA` 中将 SHA 替换为审查过的完整提交号。
3. 用 `npm start` 查看工具定义，编辑 `args.json`，按项目 README 中的命令用所选语言调用。注意避免重复写入。
4. 在[兼容性认证中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/)打开 `compatibility.json`。只有 `expected.json` 中的来源、工具和参数都匹配，才会逐字核对输出。无匹配基准时只记录执行结果。本机报告不带签名。

## 批量比较多个插件

在[批量清单](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/#batch)中选择最多 100 个固定版本的 npm 包或 GitHub 完整提交号。解压后运行 `npm ci --ignore-scripts` 和 `npm start` 预演。逐项核对来源和参数，在没有凭据的受限环境执行 `npm start -- --trust`，安装与发现过程会运行第三方代码。仅在确认可以调用时追加 `--call`。

在浏览器导入 `compatibility.json`。一项失败时，其余项目会继续检测。只有返回文本与 `expectedText` 匹配才计入结果匹配，缺少基准的调用会单列。详见 [SDK、CLI 与 CI 说明](../../docs/community.md)。

## 先确认将要运行哪一份代码

在[已安装 SDK 的项目](../../docs/distribution.md)中执行以下命令。示例使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）和本地脚本模型，不需要 DeepSeek 密钥。

```sh
npx --no-install dsh-app plugins search dsh-units --github --json
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units --dry-run
```

搜索结果里的 `selector` 可以传给安装命令。值为空时，该条目仅供浏览。省略 `--github` 会同时查询 DSH 市场和 GitHub 仓库目录。SDK 下载索引，在本地匹配关键词。一方不可用时，先看返回的 `unavailable`，以免漏掉整个来源。

预演会把 GitHub 默认分支解析为完整提交号。它不写入项目，也不执行插件。分支会移动，下面使用[实测的提交](https://github.com/TYEclipse/dsh-units/tree/c2ddd12d56e3bc027eb72cb0e166f86e4417962b)。即使今天预演得到不同的提交，也能复核当时的代码。

> **运行前先审查代码与依赖。** 安装时会跳过 npm 生命周期脚本，但 `--trust` 会启动 DSH 并执行插件初始化。工作进程能访问其权限范围内的文件和网络。请在受限环境中运行。

```sh
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units#c2ddd12d56e3bc027eb72cb0e166f86e4417962b --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call convert_unit '{"value":2,"from":"km","to":"m"}'
```

这个提交注册了四个工具。调用时用工具名 `convert_unit`，包名 `dsh-units` 只用于标识插件。命令行应返回以下内容。

```json
{
  "ok": true,
  "tool": "convert_unit",
  "text": "2 km = 2000 m (length, × 1000)"
}
```

## 为什么不用为每个包写适配器

[安装器](../../src/tooling/plugins/community-install.ts)先把依赖放进独立的临时目录，再让 DSH 在 `sdk-minimal` 中加载插件。它从模型请求中读取实际注册的工具名，检查冲突，通过后才写入 `plugins.json`。项目的 `package.json` 和锁文件保持原样。

清单记录了来源、版本和工具名。调用时 SDK 还会向运行中的插件读取参数定义。可以把下面的代码保存为 `check-units.mjs`，用 `node check-units.mjs` 给部署流程加一道验收。

```js
import assert from 'node:assert/strict'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'

const plugins = await loadPlugins('./plugins.json')
const units = plugins.filter(p => p.id === 'dsh-units')
assert.equal(units.length, 1)

const result = await callPluginTool(units, 'convert_unit', {
  value: 2, from: 'km', to: 'm',
})
assert.equal(result.text, '2 km = 2000 m (length, × 1000)')
console.log(result)
```

[直接调用](../../src/tooling/plugins/call.ts)在同一个工作进程里完成两轮交互。

1. 第一轮核对工具清单，按目标工具的参数定义校验输入，再发出一次调用。
2. 第二轮按调用 ID 配对 `tool_use` 和 `tool_result`，确认执行记录中只有目标工具，并返回文本。

这个断言能发现输出格式变化。若后续要据此计费，建议由业务代码校验数值、单位与精度。服务端还要核验当前用户能否读取这张工单，固定允许调用的工具，避免将请求中的任意工具名或安装地址交给 SDK。

## 企业内网如何限制来源

npm 插件可按精确版本预演。下面假设团队的 DSH format-1 索引 `approved-index.json` 已收录该版本。

```sh
npx --no-install dsh-app plugins search dsh-calc-tool --index ./approved-index.json
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --index ./approved-index.json --dry-run
```

指定自有索引后，搜索只读该来源。安装时也要传入 `--index` 才会核对收录情况。审查通过后，将预演命令中的 `--dry-run` 换成 `--trust` 即可安装。

索引控制查找范围，npm 配置决定包的下载来源。直接指定精确版本且省略 `--index` 会跳过目录检查。内网部署还需配置 npm 镜像和网络出口策略，恢复时同样适用。

## 换一台机器后如何复验

将审查过的 `plugins.json` 和 `check-units.mjs` 随代码提交，确认清单中没有凭据。新机器安装项目依赖后，先预演恢复计划，再对可信清单执行恢复。

```sh
npx --no-install dsh-app plugins restore --dry-run
npx --no-install dsh-app plugins restore --trust
npx --no-install dsh-app plugins list --json
node check-units.mjs
```

恢复会逐项核对顶层版本或提交号以及工具名。间接依赖仍可能变化，因此值得保留上面的行为断言。

| 现象 | 优先检查 |
| --- | --- |
| 部分插件恢复失败 | 用 `list --json` 找出 `resolved: false`。清单合法时，CLI 仍能单独调用已恢复的工具。`tools` 和 `loadPlugins` 则需要整份清单可用。 |
| `PLUGIN_CAPABILITY_MISSING` | 检查插件入口、平台和配置。GitHub 仓库需要可直接运行的包。仅注入上下文的插件需要提供 `contextIncludes`。 |
| `UNEXPECTED_TOOL` | 对比清单和运行时的工具名，检查依赖与配置变更，再决定是否批准新增能力。 |
| `MISSING_RECEIPT` 或超时 | 写操作可能已经生效。先按业务单号查询实际状态，再决定是否重试。 |

[四款插件的复验脚本](../../examples/community.mjs)还演示了如何清空示例安装目录、按清单恢复并逐个核对结果。更多配置见[社区插件指南](../../docs/community.md)。
