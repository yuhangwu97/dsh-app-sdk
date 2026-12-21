# 企业插件市场与版本管理

在「插件管理中心」中，企业管理员可安装、升级、锁定或卸载宿主已审核的插件。每家企业独立选择版本与授权。只有出现在「受信目录」中的版本可在线安装，普通 npm 目录条目供选型参考。

## 本机体验

1. 按[应用编排指南](studio.zh-CN.md)启动工作空间，使用示例租户 A 管理员进入 `/#plugins`。选择「受信目录」里的「纪要排版」，点击「安装插件」，选择 `1.0.0` 并核对指纹。
2. 安装后状态为「待批准」。点击「批准授权」，在应用画布中添加插件节点，选择 `format-notes`。画布预览跳过外部执行器，发布后从员工页提交多行文本，观察每行的项目符号。
3. 点击「锁定版本」，确认升级和卸载不可选。仍可撤销授权。解锁后升级到 `1.1.0`，原授权失效，引用插件的正式版下线。重新批准并发布，再次运行时应看到数字编号。
4. 点击「卸载」，核对受影响的应用。卸载后草稿保留，插件回到可安装状态。另一家企业的版本和授权不受影响。

演示的两版排版工具由 SDK 提供，不下载 npm 包。固定接入的 `studio.plugins` 和内置插件由宿主管理版本，在此页面只管理授权。

![插件升级后等待授权](assets/studio-plugins.png)

## StudioExtension

通过 `studio.extensions` 提供受信版本。每项在 [StudioPlugin](studio.zh-CN.md#createenterpriseconsole) 的 `id`、`name`、`version`、`summary`、`tools` 和 `execute` 上增加以下字段。

| 字段 | 契约 |
| --- | --- |
| `integrity` | 受审制品或依赖锁文件的 SHA-256，64 位小写十六进制。由宿主计算并核验 |
| `prepare?(): Promise<void>` | 可选，下载或准备固定制品。须可重复调用，不得在回调中修改租户授权。失败返回 `INSTALL_FAILED`，已选版本不变 |

相同 ID 的版本使用同一名称和不同的精确语义版本，最多注册 256 个版本，每个租户最多安装 100 项。不可与固定插件共用 ID。版本指纹 `pin` 覆盖 ID、名称、版本、工具清单和完整性摘要。改变插件代码、工具参数映射或执行权限时，请重新审核并使用新版本。每次启动都要提供受信目录，保留仍在使用的旧版本。已安装的指纹在目录中消失时，执行会被拒绝。

## npmExtension

企业脚手架的 [extensions.mjs](../examples/templates/extensions.mjs) 提供 npm 安装适配器。先在独立审核环境为每个版本生成只有一个直接依赖的 npm v3 锁文件。

```sh
mkdir calc-0.1.0
cd calc-0.1.0
npm init -y
npm install --package-lock-only --save-exact --ignore-scripts --no-audit --no-fund dsh-calc-tool@0.1.0
shasum -a 256 package-lock.json
```

审核包源码、工具范围、依赖和所有下载地址。适配器只接受固定版本、HTTPS 来源和带 SHA-512 完整性值的依赖。确认通过后，将锁文件和审批确认的 SHA-256 分别交给部署环境。以下代码在服务端执行，`store` 使用[目标企业专属的检查点存储](onboarding.zh-CN.md)，示例路径按实际部署替换。

```js
import { npmExtension } from './extensions.mjs'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const calculator = npmExtension({
  trust: true,
  id: 'calc', name: 'dsh-calc-tool', version: '0.1.0',
  summary: 'Calculate an expression, e.g. 1280 * 0.85',
  tools: ['calc'], tool: 'calc', args: input => ({ expression: input }),
  cache: '/srv/dsh/approved-artifacts',
  lockfile: '/srv/dsh/reviews/calc-0.1.0/package-lock.json',
  integrity: process.env.APPROVED_CALC_LOCK_SHA256,
})
const instance = createEnterpriseConsole({
  tenant: 'east', store, studio: { extensions: [calculator] },
})
```

升级时同时注册新旧版本。管理员点击安装后，服务端校验锁文件并在独立暂存目录用 `npm ci --ignore-scripts` 安装，核验包名、版本和 DSH 入口后把制品存入摘要目录。实际调用经过 `loadDshPlugin`、权限复核与 `callPluginTool`。若使用自建执行服务，请等价地复核授权和工具清单。

- 适配器需要 Node.js、npm、受保护的可写缓存和受控网络。部署时限制安装进程的网络、文件和凭据范围，隔离插件执行进程。第三方代码继承进程权限。
- 若插件从宿主加载 `@deepseek-ai/dsh-tools` 等依赖，请在宿主项目中安装并锁定兼容版本，再把缓存设在项目下。例如宿主依赖位于 `/srv/dsh/node_modules` 时，可使用 `/srv/dsh/approved-artifacts`。
- 缓存命中时复核锁文件与插件元数据。宿主负责保护已安装文件，防止缓存被篡改。多实例需要一致的制品目录。卸载只移除租户绑定，不删除其他租户可能使用的文件。清理前核对全部租户和在途任务。
- 受信目录、参数映射、下载地址和目录路径仅来自服务端配置。浏览器不能提交自定义包名或命令。

## instance.apply

以已验证的管理员身份 `admin` 读取 `instance.view(admin)`。从 `studio.plugins[]` 获取 `managed`、`installed`、`available`、`locked` 和 `offers`。安装前 `offers` 列出全部版本，安装后只列出更高版本。

```js
const { version, studio } = await instance.view(admin)
const plugin = studio.plugins.find(p => p.id === 'calc')
if (plugin?.managed && !plugin.installed) {
  const offer = plugin.offers.find(p => p.version === '0.1.0')
  if (offer && offer.integrity === process.env.APPROVED_CALC_LOCK_SHA256) {
    await instance.apply(admin, {
      type: 'pluginInstall', id: plugin.id, pin: offer.pin, version,
    })
  }
}
```

每个命令都需要 `id`、`pin` 和最新控制台 `version`。成功返回新控制台版本。管理端等效接口为 `GET /api/state`、`POST /api/action`，使用管理会话和当前企业的 `X-Console-Tenant`。

| type | pin 来源与行为 |
| --- | --- |
| `pluginInstall` | 选定 `offers[].pin`。安装后单独授权 |
| `pluginUpgrade` | 选定更高版本的 `offers[].pin`。锁定时拒绝，升级后旧授权失效 |
| `pluginLock` | 当前 `plugin.pin`，另传 `locked: true` 或 `false`。切换版本保护，不改变授权 |
| `pluginRemove` | 当前 `plugin.pin`。锁定时拒绝，卸载时撤销授权 |
| `grant` | 当前可用版本的 `plugin.pin`，另传 `enabled: true` 或 `false` |

暂停期间不允许安装、升级和新增授权。升级、卸载或撤权会下线引用旧插件的正式版。如仅灰度版引用，撤回灰度并保留正式版。恢复后需明确发布或[回滚到授权仍匹配的历史版本](publishing.zh-CN.md)。审批员和审计员只读。遇到 `PLUGIN_CONFLICT` 或 `REVISION_CONFLICT`，先刷新检查当前版本与锁定状态。超时后先核对操作审计，暂存成功不能证明租户安装已提交。
