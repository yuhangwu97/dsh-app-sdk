# 应用市场与 Agent 编排

用两个企业的差旅制度走通安装、试运行、发布和撤权。控制台随 dev.12 滚动包提供。安装后在本机运行，官网仅提供文档与下载。

## 启动控制台

使用 Node.js 24.9+。下载[企业工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，解压后进入含 `package.json` 的目录。

```sh
npm install --ignore-scripts
npm run studio -- --port 18874
```

已有 Node.js 项目可以直接安装[滚动包](distribution.md)，无需生成工作空间。

```sh
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
npx --no-install dsh-app console --studio --port 18874
```

打开 `http://127.0.0.1:18874/#market`，选择云帆科技和管理员。端口冲突时省略 `--port 18874`，按终端地址访问。演示使用合成数据，无需模型密钥，进程停止后清空。不要输入真实资料或对外开放端口。工作空间的 `npm start` 单独启动员工界面，两边的用户和应用没有自动绑定。

## 安装并发布第一条流程

1. 在「应用市场」选择「差旅报销预审」，查看步骤，点击「安装应用」。应用 ID 填 `expense`，本机演示预算可填 0。相同模板可用不同 ID 安装多份。
2. 进入「Agent 编排」，选中「核对报销条件」，编辑节点指令。拖动节点或使用上下移动按钮调整顺序。保留「提交人工复核」作为最后一步。
3. 输入「差旅报销」并试运行。逐步查看发票条款、拼接的提示词和复核预览。云帆科技的制度要求返程后 30 天内提交发票。
4. 保存草稿，再发布。修改并再次保存草稿，已发布版本继续生效。可对照线上步骤、还原到画布或导出流程 JSON。需要暂停调用时，到「应用与预算」停用应用。
5. 从「企业与租户」切换为北辰制造的管理员。重新安装同一个 `expense`，试运行相同输入。北辰的制度期限为 15 天，两家企业各自维护应用、成员、插件授权、预算、审批和操作记录。

![应用市场安装差旅报销预审](assets/studio-market.png)

| 模板 ID | 模板 | 主要步骤 |
| --- | --- | --- |
| `expense` | 差旅报销预审 | 检索、核对条件、复核 |
| `policy` | 制度问答 | 检索并按段落回答 |
| `support` | 售后客服 | 核对规则、拟定答复、复核 |
| `privacy` | 联系信息脱敏 | 遮盖常见手机号与邮箱、复核 |
| `summary` | 会议纪要 | 提取决议、整理待办 |
| `handoff` | 工单交接 | 脱敏、整理交接单、复核 |

## 管理插件和访问权限

在「插件管理中心」批准 `redact`，安装并发布「联系信息脱敏」。撤销授权前可以查看受影响的应用。撤销会下线依赖它的发布版本，草稿保留。重新批准后需要重新发布。内置 `text-stats` 统计字数和行数，会保留原文。脱敏规则只覆盖常见格式，不能作为完整的数据防泄漏方案。

目录中的社区包由宿主审核、安装、注册后才可批准。示例 [studio-host.mjs](../examples/templates/studio-host.mjs) 提供 `calculatorPlugin()`，宿主安装并审核 `dsh-calc-tool@0.1.0` 后，可设置 `studio.plugins = [await calculatorPlugin()]`，在插件中心批准 `calc`，再给应用添加插件节点。输入示例为 `1280 * 0.85`。浏览器试运行跳过外部插件，正式执行才会调用 [callPluginTool](plugin-api.zh-CN.md)。授权指纹覆盖 ID、名称、版本和工具列表，代码完整性仍需锁文件与制品校验。

| 角色 | 权限 |
| --- | --- |
| 管理员 | 安装、编排、试运行、发布、授权、管理成员与预算、审批他人提交的申请 |
| 审批员 | 查看配置和审计，审批他人提交的申请 |
| 审计员 | 只读，不能执行流程 |
| 普通成员 | 无管理页权限，由业务后端按应用授权执行已发布流程 |

## createEnterpriseConsole

以下示例可在已安装 SDK 的空目录保存为 `expense.mjs` 后用 `node expense.mjs` 运行。使用内存存储，独立于上述浏览器进程。

```js
import { createEnterpriseConsole, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'

const tenant = 'east'
const who = { tenant, user: 'lin' }
const admin = createEnterpriseConsole({
  tenant, store: memoryCheckpointStore(),
  studio: { previewDocuments: [
    { id: 'expenses', revision: 'v1', text: '差旅报销需在返程后 30 天内提交发票。' }
  ] }
})
await admin.bootstrap({
  members: [{ id: 'lin', name: '林可', department: 'IT', role: 'admin', active: true }],
  apps: []
})
let version = (await admin.view(who)).version
version = await admin.apply(who, {
  type: 'install', template: 'expense', id: 'expense', name: '报销预审', budget: 0, version
})
const { studio } = await admin.view(who)
const { id, steps } = studio.installed.find(app => app.id === 'expense')
const preview = await admin.runStudio(who, { id, steps, input: '差旅报销', version })
console.log(preview.trace)
await admin.apply(who, { type: 'flow', id, steps, publish: true, version })
```

| 方法 | 参数和结果 |
| --- | --- |
| `bootstrap(seed)` | 开户时执行一次。至少一名有效管理员，重复初始化返回 `REVISION_CONFLICT` |
| `view(who)` | 返回 `version` 和 `studio` 下的 `catalog`、`installed`、`plugins`、`grants` |
| `apply(who, cmd)` | 返回新版本号。安装时 `budget` 为非负整数，1 元等于 1,000,000 单位。保存草稿用 `publish: false` |
| `apply(who, { type: 'grant', id, pin, enabled, version })` | `pin` 取自当前插件信息，`enabled: false` 撤销授权 |
| `runStudio(who, { id, steps, input, version })` | 只读预览，返回 `output` 和每步带输出的 `trace`。只用预览资料和内置插件，不请求模型、不提交审批 |
| `runPublished(who, { id, input, requestId }, authorize, signal?)` | 服务端按发布版本执行。返回 `revision`、`output`、只含节点类型和名称的 `trace`、可空的 `approvalId` |

## runStudio

在编辑器中点击「试运行」，可以在发布前逐步核对输入和输出。下图展示北辰制造自己的条款。

![北辰制造试运行检索到 15 天的报销期限](assets/studio-designer.png)

每条流程包含 1 至 8 个串行节点，每步接收上一步的文本。节点包含 `kind`、`label`、`instruction`。检索节点 `retrieve` 最多取 3 条，指令为空时用上一步输出检索。生成节点 `agent` 必须填写指令。插件节点 `plugin` 还需要同名字段指定插件 ID。复核节点 `review` 只能放在末尾。输入最多 2,000 个 UTF-16 单元，每步输出最多 16,000 个。

## createMultiTenantConsoleHandler

生成的项目包含 [studio-host.mjs](../examples/templates/studio-host.mjs)。以下是服务端接线片段，`companies`、`resolveSession`、`canRunApp` 和租户专属的存储、知识访问策略与密钥由宿主提供。每个租户先按[控制台开户示例](console.md)初始化一次。只为获准调用模型的企业注入 `agent`。

```js
import { createStudioHost, deepSeekStep } from './studio-host.mjs'

const host = createStudioHost({
  origin: 'https://console.example.org',
  authenticate: resolveSession,
  allow: canRunApp,
  tenants: companies.map(company => ({
    name: company.name, tenant: company.id, store: company.store,
    studio: {
      knowledge: company.knowledge,
      agent: company.modelKey ? deepSeekStep(company.modelKey) : undefined,
      plugins: company.reviewedPlugins
    }
  }))
})
// host.handler 用作独立控制台来源的 Node.js request listener。
// 以下调用放在已鉴权的业务后端，requestId 由服务端分配。
const result = await host.invoke(token, { id: 'expense', input, requestId }, signal)
```

- `createMultiTenantConsoleHandler({ tenants, origin, authenticate })` 通过服务端会话返回的 `{ tenant, user }` 选择租户。企业切换需重新认证。管理接口使用 Bearer 会话，`GET /api/state` 读快照，`POST /api/action` 提交命令，`POST /api/studio/run` 只做预览。两种 POST 需发送 JSON、当前 `version` 和 `X-Console-Tenant`。403 先核对会话和授权，409 先重新读取配置、核对差异。

## runPublished

- 正式执行在节点前后复核会话、成员、应用、发布版本和插件授权。宿主回调接收 `principal, app, requestId, input, instruction, checkAccess, signal`。调用业务工具前应重新验权并传递取消信号。未配置模型或知识适配器时对应步骤报 `NOT_CONFIGURED`。生产知识库必须按当前用户过滤资料。
- 末尾复核会写入金额为 0 的待审批单。宿主按 `approvalId` 安全保存并展示待审内容。审批前只可作为草稿，审批后由业务服务复验再办理。控制台不会自动付款或写入业务系统。
- 对付费节点由宿主接入 [reserve 与 settle](console.md)、调用幂等和对账。请求号不会自动去重所有外部调用，并发冲突或超时后先查原单。生产环境应配置独立 HTTPS 来源、租户绑定的持久化存储及隔离的插件运行环境。
