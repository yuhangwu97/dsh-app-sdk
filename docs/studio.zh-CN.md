# 应用市场与 Agent 编排

从 9 个通用模板开始，在自由画布中配置执行路径。发布后可[打开员工网页、调用 API 或嵌入企业门户](publishing.zh-CN.md)。自 `0.12.0` 起，控制台位于独立的 [`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md) 包（`0.11.0` 及更早版本内置在 `@yuhangwu97/dsh-app-sdk`）。安装后在本机运行，官网仅提供文档与下载。

## 启动控制台

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。下载[企业工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，解压后进入含 `package.json` 的目录。

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

需保留应用、知识文档和运行记录时，请使用[持久化部署向导](studio-deploy.zh-CN.md)。

已有 Node.js 项目可以直接从 npm 安装核心 SDK 与 Studio 包（`0.12.0` 为当前发布版本，见 [Studio 包](studio-package.zh-CN.md)；请让两个包保持同一精确版本），无需生成工作空间。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
npx --no-install dsh-app console --studio --port 18874 --app-port 18875
```

`dsh-app console` 需要 `@yuhangwu97/dsh-app-studio`，缺少时 CLI 会返回 `NOT_CONFIGURED` 安装提示。`0.12.0` 之前控制台内置在 `@yuhangwu97/dsh-app-sdk` 中。

打开 `http://127.0.0.1:18874/#market`，选择示例租户 A 和管理员。端口冲突时省略对应参数，终端会打印管理地址 `origin` 和应用地址 `publishOrigin`。演示使用合成数据，无需模型密钥，进程停止后清空。不要输入真实资料或对外开放端口。工作空间的 `npm start` 单独启动员工界面，两边的用户和应用没有自动绑定。

## 在自由画布上编排

1. 从「应用市场」安装「工单分流」，保留 ID `triage`。同一模板可用不同 ID 安装多份。点击「进入编排」。
2. 选中「是否涉及退款」，查看右侧条件和路径。输入「我要退款」并试运行，命中退款处理。换成「查一下物流」会走一般咨询。两条路径都抵达人工复核。试运行可逐步查看输出，不创建审批单。
3. 拖动节点只改变位置。点击节点底部的加号再选择目标建立连线，在右栏断开或交换路径。拖动画布空白处平移，用底部按钮缩放、适应窗口、撤回和自动整理。
4. 保存草稿，刷新确认布局。点击「发布」后进入[发布中心](publishing.zh-CN.md)，从员工页面实际提交一条工单。修改草稿不影响在线版本，可把当前发布版载回画布。导出 JSON 包含步骤、坐标和连线，不含插件实现或授权。可在[私有市场](exchange.zh-CN.md)导入为独立模板，或直接用已保存的草稿创建模板。
5. 需要同时处理多件事时安装「项目周报」。进展和风险两个节点接收同一份项目记录，汇总节点按固定顺序接收两份输出。
6. 需要多位专家处理同一份输入时，选择「多 Agent」，填写 2 至 4 个角色、各自的任务和汇总指令。发布并运行后，按请求号在[运行调试](runs.zh-CN.md)里查看每个角色的执行状态与耗时。

安装「申请金额分流」，使用 `{"amount":1800}` 和 `{}` 比较正常与异常路径。详见[变量映射、条件组和按需复核](flow-controls.zh-CN.md)。

![工单分流画布与分支条件](assets/studio-canvas.png)

### 复用流程和设置异常路径

1. 在同一企业安装「会议纪要」和「制度问答」。打开「制度问答」，选中「生成答复」，将「循环次数」设为 2 轮。可以指定结束词，如「已核对」。每轮都将上一轮输出交给同一条指令，正式运行可能产生多次模型费用。
2. 选中「检索制度」，设置繁忙重试次数，点击「添加异常分支」。成功和异常各新增一个示例 Agent，随后汇合。检查汇合后的指令能否处理缺少依据的情况。断开并重连路径可改变汇合点。两条已有并行路径也可直接改为成功和异常。
3. 选中一个普通节点，点击「子流程」。画布先复制第一个可用草稿，在「从已保存草稿替换副本」中改选「会议纪要」。展开副本核对节点与连线。只列出其他仅含检索、映射、条件或 Agent 的已安装草稿，含插件、人工复核、多 Agent 团队或子流程的应用不可复制。来源之后的编辑不会修改副本，更新时需重新复制并发布。
4. 试运行并展开各步输出，查看选中的路径、子流程和循环轮次。预览只拼接提示词，所以指令本身包含结束词也会提前结束。灰度期间仍可保存草稿，须先到发布中心全量发布或撤回灰度，才能在画布直接发布。

## 选择应用模板

| 模板 ID | 模板 | 主要步骤 |
| --- | --- | --- |
| `connector-lookup` | 单据状态查询（本机演示额外提供） | 授权后用 `A41` 查询示例单据 |
| `intake` | 申请金额分流 | 读取 JSON 字段、数值分流、仅异常时复核 |
| `triage` | 工单分流 | 匹配关键词、分流、复核 |
| `brief` | 项目周报 | 整理记录、并行提取进展和风险、汇总 |
| `expense` | 差旅报销预审 | 检索、核对条件、复核 |
| `policy` | 制度问答 | 检索并按段落回答 |
| `support` | 售后客服 | 核对规则、拟定答复、复核 |
| `privacy` | 联系信息脱敏 | 遮盖常见手机号与邮箱、复核 |
| `summary` | 会议纪要 | 提取决议、整理待办 |
| `handoff` | 工单交接 | 脱敏、整理交接单、复核 |

## 管理插件和访问权限

[受信插件目录](extensions.zh-CN.md)支持按企业安装、锁定、升级和卸载宿主审核过的版本。选定版本后需另行授权。升级和卸载会撤销旧授权，仅灰度版引用时只撤回灰度。

在「插件管理中心」批准 `redact`，安装并发布「联系信息脱敏」。撤销授权前可以查看受影响的应用。撤销会下线依赖它的发布版本，草稿保留。重新批准后需要重新发布。内置 `text-stats` 统计字数和行数，会保留原文。脱敏规则只覆盖常见格式，不能作为完整的数据防泄漏方案。

也可以在宿主中固定安装和注册已审核的插件。示例 [studio-host.mjs](../examples/templates/studio-host.mjs) 提供 `calculatorPlugin()`，宿主安装并审核 `dsh-calc-tool@0.1.0` 后，可设置 `studio.plugins = [await calculatorPlugin()]`，在插件中心批准 `calc`，再给应用添加插件节点。输入示例为 `1280 * 0.85`。浏览器试运行跳过外部插件，正式执行才会调用 [callPluginTool](plugin-api.zh-CN.md)。授权指纹覆盖 ID、名称、版本、工具列表及启用的 `refreshOnResume` 标记，代码完整性仍需锁文件与制品校验。

| 角色 | 权限 |
| --- | --- |
| 管理员 | 安装、编排、试运行、发布、授权、管理成员与预算、审批他人提交的申请 |
| 审批员 | 查看配置和审计，审批他人提交的申请 |
| 审计员 | 只读，不能执行流程 |
| 普通成员 | 无管理页权限，由业务后端按应用授权执行已发布流程 |

## createEnterpriseConsole

以下示例可在已安装 SDK 的空目录保存为 `expense.mjs` 后用 `node expense.mjs` 运行。使用内存存储，独立于上述浏览器进程。

```js
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'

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
| `view(who)` | 返回 `version` 和 `studio`。管理员另见 `library` 和 `templates`，管理员与审计员可读取 `runs` |
| [inspect(who, input)](library.zh-CN.md#instanceinspect) | 管理员预览文档分段或用自身读者权限检索企业知识库 |
| `apply(who, cmd)` | 返回新版本号。安装时 `budget` 为非负整数，1 元等于 1,000,000 单位。保存草稿用 `publish: false` |
| `apply(who, { type: 'grant', id, pin, enabled, version })` | `pin` 取自当前插件信息，`enabled: false` 撤销授权 |
| `runStudio(who, { id, steps, input, version })` | 只读预览，返回 `output` 和每步带输出的 `trace`。检索使用预览资料或选定的企业知识库。只执行内置插件，不请求模型、不提交审批 |
| `runPublished(who, { id, input, requestId }, authorize, signal?)` | 服务端按发布版本执行。返回 `revision`、`output`、只含节点 ID、类型和名称的 `trace`、可空的 `approvalId` |

## runStudio

用「差旅报销预审」核对租户资料。示例租户 A 与示例租户 B 各安装同一个 `expense`，输入「差旅报销」。同名文档在两个租户分别显示 30 天和 15 天，切换租户需重新认证。

| 字段 | 规则 |
| --- | --- |
| `id`、`x`、`y`、`next` | 每个节点提供唯一 ID、0 至 4000 的整数坐标和目标 ID 数组。旧流程全部省略这四项时仍按数组串行执行 |
| `kind`、`label`、`instruction` | 节点类型、名称和指令。名称 1–40，指令最多 600 个 UTF-16 单元。生成和映射节点必须提供非空指令 |
| `map` | [文本模板](flow-controls.zh-CN.md#studiostep)读取当前输入或直接父节点字段。可以配置 `onError: true` 走异常路径 |
| `branch` | 使用[条件组](flow-controls.zh-CN.md#conditions)或按输入是否包含非空指令指定的字串分流，区分大小写。`next` 依次是命中和否则两个不同目标。只执行选中的路径 |
| `retrieve`、`agent`、`plugin` | 检索、生成、调用插件。检索默认以上一步输出为查询，指定指令则用固定查询，最多返回 3 条。插件节点还须提供 `plugin` ID |
| `review` | 人工复核只能是唯一出口，`next` 为空。可选择[仅异常路径复核](flow-controls.zh-CN.md#onlyonerror) |

每张图 1–16 个节点，单入口、单出口、全连通、无环。普通节点最多 4 条出线，多个目标并行处理，每次运行每层最多同时执行 4 个节点。汇合时按父节点在 `steps` 中的顺序用两个换行拼接，跳过未执行的路径。初始输入上限 2,000，合并输入及单步输出上限 16,000 个 UTF-16 单元。未明确处理的错误会终止后续执行。所有引用的插件都需提前授权。

### 循环、检索重试与子流程契约

| 节点 | 可选配置和执行规则 |
| --- | --- |
| `agent` | `repeat` 为 1–4，默认 1。至少 2 轮时可指定 `until`，去除首尾空白后长 1–80。输出包含该文本时提前结束，区分大小写。每轮执行前复验权限，调用失败立即停止 |
| `team` | [多人协作节点](runs.zh-CN.md#studiostep)。必填 `members` 和汇总指令 `instruction`。仅可用于顶层，角色共用执行人的权限 |
| `retrieve` 的 `source` | 选 `'library'` 时只读取[企业知识库](library.zh-CN.md)。省略则预览使用 `previewDocuments`，正式执行使用 `studio.knowledge` |
| `retrieve` | `retries` 为 0–2，默认 0。仅当 `knowledge.search` 抛出 `new AppError('TENANT_BUSY')` 时重试，分别等待 100 和 200 毫秒。无结果不重试 |
| `retrieve` 的 `onError: true` | 要求两个不同目标，按 `next: [成功, 异常]` 排列。无命中或重试耗尽时仅传递 `[检索异常 · 未命中]` 或 `[检索异常 · 服务繁忙]`。关闭时正式执行无命中报 `INSUFFICIENT_EVIDENCE`，预览保留未命中提示 |
| `subflow` | 必填 `instruction: ''` 和 `steps`。仅允许一层内联子图，可用旧式串行数组或完整图。沿用当前应用的身份、知识适配器和模型配置。子图占用一个工作槽，内部顺序调度 |

展开上限为 32 步。计入两条路径、每轮 Agent、各协作角色与汇总、每次检索尝试、子流程容器及其内部步骤。禁止回连形成环路。授权失败、会话过期、取消、预算不足、审批失败、插件异常和缺少适配器都不能通过检索分支恢复。画布不会自动重试插件、模型或审批。

将以下片段接在上面的 `expense.mjs` 末尾。两次预览的顶层路径分别应为 `lookup → answer → approval` 和 `lookup → missing → approval`。示例最后仅保存草稿，已发布版本保持不变。

```js
const draft = [
  { id: 'lookup', x: 200, y: 20, kind: 'retrieve', label: '查找制度',
    instruction: '', retries: 1, onError: true, next: ['answer', 'missing'] },
  { id: 'answer', x: 20, y: 180, kind: 'subflow', label: '依据核对',
    instruction: '', next: ['approval'], steps: [
      { kind: 'agent', label: '整理依据', instruction: '仅按检索结果列出相关条款。' },
      { kind: 'agent', label: '核对引用', instruction: '核对段落编号，完成时附上「已核对」。',
        repeat: 2, until: '已核对' }
    ] },
  { id: 'missing', x: 380, y: 180, kind: 'agent', label: '转人工',
    instruction: '提示暂时缺少依据，请人工核实。', next: ['approval'] },
  { id: 'approval', x: 200, y: 340, kind: 'review', label: '提交复核',
    instruction: '', next: [] }
]
const current = (await admin.view(who)).version
for (const input of ['差旅报销', 'zzzzzzzz']) {
  const result = await admin.runStudio(who, { id, steps: draft, input, version: current })
  console.log(result.trace.map(step => step.id))
  console.dir(result.trace.find(step => step.id === 'answer')?.children, { depth: null })
}
await admin.apply(who, { type: 'flow', id, steps: draft, version: current, publish: false })
```

预览的 `trace[].children` 展示实际执行的子步骤和多轮输出。正式执行的 `trace` 只返回顶层节点标识、类型和名称。宿主收到的 `nodeId` 用 `/` 分隔父子，用 `#` 标记多轮序号，如 `answer/step-2#1`。记录调用时需同时保留租户、应用、请求号和完整节点标识。

## createMultiTenantConsoleHandler

生成的项目包含 [studio-host.mjs](../examples/templates/studio-host.mjs)。以下是服务端接线片段，`companies`、`resolveSession`、`canRunApp` 和租户专属的存储、知识访问策略与密钥由宿主提供。每个租户先按[企业开户与登录指南](onboarding.zh-CN.md)初始化一次。下例只为获准企业配置文本回调 `agent`。需要切换供应商和核对用量时，按[模型路由与成本管理](model-center.zh-CN.md)注册 `providers`。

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

- `createMultiTenantConsoleHandler({ tenants, origin, authenticate })` 通过服务端会话返回的 `{ tenant, user }` 选择租户。企业切换需重新认证。管理接口使用 Bearer 会话，`GET /api/state` 读快照，`POST /api/action` 提交命令，`POST /api/studio/run` 只做预览。管理端还支持 `POST /api/library/inspect` 预览分段或检索、`POST /api/templates/offers` 查询其他企业共享的模板。POST 需发送 JSON、当前 `version` 和 `X-Console-Tenant`。请求体按请求截止时间读取，慢速或分段发送的正文会以 `504 ABORTED` 中止并返回 `Connection: close`；控制台超大正文仍返回 `400 INVALID_INPUT`。403 先核对会话和授权，409 先重新读取配置、核对差异。

## runPublished

- 正式执行在节点前后复核会话、成员、应用、发布版本和插件授权。宿主回调接收 `principal, app, requestId, nodeId, input, instruction, checkAccess, signal`。团队分工另含 `role`，仅描述任务。调用业务工具前应重新验权并传递取消信号。未配置模型或知识适配器时对应步骤报 `NOT_CONFIGURED`。生产知识库必须按当前用户过滤资料。
- 末尾复核会写入金额为 0 的待审批单。宿主按 `approvalId` 安全保存并展示待审内容。审批前只可作为草稿，审批后由业务服务复验再办理。控制台不会自动付款或写入业务系统。
- 对付费节点由宿主接入 [reserve 与 settle](console.md)、调用幂等和对账。请求号不会自动去重所有外部调用，并发冲突或超时后先查原单。生产环境应配置独立 HTTPS 来源、租户绑定的持久化存储及隔离的插件运行环境。
