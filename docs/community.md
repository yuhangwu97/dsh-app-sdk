# Search, install and call DSH community plugins

[简体中文](#中文说明) · [Install the SDK](distribution.md) · [Runnable checks](../examples/community.mjs) · [DSH market format](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)

Run these commands from an npm project with the SDK installed. The SDK asks DSH for the tools and input schemas each plugin actually registers. A compatible plugin needs no SDK adapter, hardcoded tool names or hand-written manifest. Direct calls use a local scripted model and require no model API key.

## Try a calculation

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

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
import {
  searchPluginDirectory, installCommunityPlugin, loadPlugins,
  describePluginTools, callPluginTool, createAgent,
} from '@yuhangwu97/dsh-app-sdk'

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
