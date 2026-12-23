# 应用发布与租户治理

将应用发布为员工网页、门户嵌入页或 HTTP API。三种入口共享应用授权、租户状态和灰度分组。以下示例适用于 `@yuhangwu97/dsh-app-sdk@0.12.0`（控制台需配合 `@yuhangwu97/dsh-app-studio@0.12.0`）与 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。

## 从画布到员工页面

解压[企业工作空间](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，在含 `package.json` 的目录启动。已从 npm 安装 SDK 的项目可以直接用 `npx --no-install dsh-app console --studio --port 18874 --app-port 18875`（0.12.0 起还需安装 [`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md)）。

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

| 入口 | 本机地址 | 谁来操作 |
| --- | --- | --- |
| [应用市场和画布](studio.zh-CN.md) | `http://127.0.0.1:18874/#market` | 管理员安装、试运行并发布 |
| 发布中心 | `http://127.0.0.1:18874/#releases` | 管理员灰度发布、回滚、复制接入代码或下线 |
| 工单分流应用 | `http://127.0.0.1:18875/apps/triage?tenant=demo` | 获准成员运行已发布版本 |
| 企业与租户 | `http://127.0.0.1:18874/#tenants` | 管理员调整配额、暂停和恢复业务 |

1. 以示例租户 A 管理员身份安装「工单分流」，ID 保留 `triage`。输入「申请退款」试运行，再输入「如何查物流」，对比两条路径。点击「发布」。
2. 进入「发布中心」，选择刚发布的应用。点击「打开应用」，在新页面使用演示成员，输入「申请退款」并运行。页面展示请求号、发布版本、执行步骤及待复核单号。回到控制台刷新，在审批收件箱查找该单号。
3. 切到「嵌入网页」，点击「预览嵌入效果」。本机演示仅允许当前控制台来源嵌入，在框内以成员身份单独登录。
4. 在画布上修改节点并保存草稿。成员仍使用原版本。若要直接替换正式版，点击「发布」。若要先让部分成员使用新流程，保留草稿并按下节操作。
5. 想体验并行流程时，安装「项目周报」并试运行。对照进展和风险两个输出，确认最终汇总收到两份内容。

![应用发布中心](assets/studio-releases.png)

两端只监听回环地址。省略端口时读取终端打印的 `origin` 和 `publishOrigin`。本机演示使用内存数据，服务进程退出时清空。演示 Agent 在本机回显提示词或截取文本，检索和内置插件在本机执行。已发布流程中的复核节点会创建演示审批单。请勿输入真实资料或把演示端口对外开放。

## 灰度发布和快速回滚

1. 在「工单分流」的「退款处理」节点修改指令并保存草稿。到「发布中心」选择该应用，点击「开始灰度」，设置为 10%。此时服务器冻结一份灰度快照。之后保存的草稿不会进入此次灰度。
2. 用演示成员输入「申请退款」，记录返回的 `revision`。刷新控制台，将比例调到 30%，用新请求号再次运行。第一次应为正式版，第二次应为灰度版。每次运行都会写入审计记录，下一次管理操作前请刷新控制台。
3. 需要停止试用时点击「撤回灰度」，保留原正式版和最新草稿。要让所有获权成员使用灰度快照，点击「全量发布」。灰度版本号随之成为正式版本号。
4. 全量发布后，在「版本历史」展开旧版本核对节点和指令，点击「回滚」并确认。系统重新核验原插件并以新版本号发布旧流程，当前草稿保持不变。再次运行时应看到新的版本号和原来的流程行为。

**分组依据**为 `SHA-256(JSON.stringify([tenant, appId, user]))`。将摘要前 8 个十六进制字符解析为无符号整数，对 100 取余，结果小于灰度百分比即使用灰度。上例 `["demo","triage","yan"]` 的摘要以 `58c9f608` 开头，分组值为 28。请求号和入口不影响分组，小团队的实际人数占比可能与设定比例不同。

## 发布管理接口

只有本租户有效管理员可以变更发布状态或读取历史快照。服务端调用 `await instance.view(who)` 读取状态，`await instance.apply(who, cmd)` 返回更新后的控制台 `version`。管理服务对应 `GET /api/state` 和 `POST /api/action`，写入返回刷新后的完整状态。使用管理员 Bearer 令牌，POST 请求以 `application/json` 发送命令并携带与会话一致的 `X-Console-Tenant`。员工令牌只用于应用服务。

| 管理命令 | 前置条件与结果 |
| --- | --- |
| `{ type: 'flow', id, version, steps, publish: false }` | 保存草稿，校验节点和插件授权。设为 `true` 可首次发布或直接替换正式版，已有灰度时需先全量或撤回 |
| `{ type: 'rollout', id, version, percent: 10 }` | 已上线且保存的草稿与正式版不同时启动。重复调用只调整既有灰度比例，要求 1–99 的整数且比例有变化 |
| `{ type: 'promote', id, version }` | 灰度转为正式，原正式版归档 |
| `{ type: 'cancelRollout', id, version }` | 移除灰度。企业暂停或应用停用期间也可操作 |
| `{ type: 'rollback', id, version, revision }` | `revision` 必须是历史中的正式版本号。仅限当前已上线且无灰度的应用 |
| `{ type: 'unpublish', id, version }` | 归档正式版，同时撤回灰度，保留草稿。调用返回 403，员工页面外壳仍可打开。恢复服务须从画布重新发布 |

以下示例假定业务后端已验证管理员 `who`，应用 `triage` 已上线，且新草稿已保存。

```js
const state = await instance.view(who)
const app = state.studio.installed.find(item => item.id === 'triage')
if (app?.published && app.dirty && !app.canary) {
  const version = await instance.apply(who, {
    type: 'rollout', version: state.version, id: app.id, percent: 10
  })
  const current = await instance.view(who)
  const updated = current.studio.installed.find(item => item.id === app.id)
  console.log(version, updated?.revision, updated?.canary?.revision)
}
```

- `studio.installed[]` 中的 `steps` 是草稿，`revision` 和 `publishedSteps` 对应正式版。`canary` 包含 `revision`、`steps`、`percent`、`current`。管理员的 `history` 按归档时间倒序保留最近 10 个旧正式版，字段同灰度但没有 `percent`。`current` 表示原插件指纹仍匹配且已授权，不能代替应用可用性检查。
- 使用读到的控制台 `version` 提交变更。不要把它与应用 `revision` 混用。遇到 409 时先重读版本、灰度和草稿，确认操作仍适用再提交。审计事件 `rollout` 记录比例，`rollback` 记录 `sourceRevision` 和新 `revision`，`run` 记录实际执行版本。
- 启动或调整灰度、全量发布和回滚均要求企业运行中、应用已启用且正式版授权有效。撤销或替换正式版依赖的插件授权会下线整个应用，仅影响灰度时只撤回灰度。重新授权不会自动恢复发布。回滚仅恢复流程和经复验的插件依赖，模型选择、知识数据、预算及外部业务写入保持当前状态。
- 运行中会在节点执行前后和提交结果前复验成员、权限与路由。若成员被停用、应用下线、企业暂停或请求应执行的版本改变，旧运行不能继续提交。应用服务不向员工返回历史、草稿或中间输出。

## 调用已发布应用

先完成上方发布步骤，再在第二个终端执行。下面的演示令牌只适用于本机示例租户 A 普通成员。每次调用分配新请求号。

```sh
curl -sS http://127.0.0.1:18875/api/apps/triage/run \
  -H 'Authorization: Bearer demo-member' \
  -H 'X-Console-Tenant: demo' \
  -H 'Content-Type: application/json' \
  --data "{\"input\":\"申请退款\",\"requestId\":\"$(node -p 'crypto.randomUUID()')\"}"
```

`POST /api/apps/{id}/run` 只接受 UTF-8 JSON。请求体最大 64 KiB。应用 ID 和请求号允许 1 至 64 个字母、数字、下划线或短横线。输入会去掉两端空白，不能为空，最长 2,000 个 UTF-16 单元。请求体只传 `input` 和 `requestId`，客户端不能覆盖版本、步骤或身份。请求体按请求截止时间读取：慢速或分段发送的正文会以 `504 ABORTED` 中止并返回 `Connection: close`，超大正文仍返回 `413`；已发布 Webhook 在同一截止时间下先读正文，再验签。

| 成功响应字段 | 如何使用 |
| --- | --- |
| `requestId` | 与原请求号一致。超时先排查原调用，不能依赖请求号自动去重所有外部操作 |
| `revision` | 实际执行的发布版本。管理配置的 `version` 还会随审批、成员或审计写入变化 |
| `output` | 最终文本。存在复核单时按待审草稿处理 |
| `trace` | 实际执行的节点，每项含 `id`、`kind` 和 `label`。中间原文只在管理员试运行时展示 |
| `approvalId` | 无复核时为 `null`，有复核时为待审批单号。宿主应安全保管正文，处理业务前复验决策和权限 |

错误体为 `{ "code": "DENIED" }` 等。401 检查会话，403 检查租户、成员、应用授权、发布和暂停状态，409 检查重复审批单号、版本或配额冲突，422 表示知识检索缺少依据，503 检查服务端适配器。输入格式错误返回 400，超大或非 JSON 请求返回 413 或 415，读取正文超过请求截止时间返回 504 `ABORTED` 并关闭连接（`Connection: close`）。

![员工提交工单后查看实际执行路径和待复核单号](assets/studio-employee.png)

## createPublishedAppHandler

导出自 `@yuhangwu97/dsh-app-sdk`。它返回 Node.js 请求处理器。业务应用与管理控制台使用独立 HTTPS 来源和会话校验，同一租户共享一个 `EnterpriseConsole` 及其持久化存储。以下是宿主接线片段，连接池、会话、授权和模型回调由业务系统提供。

```js
import {
  createEnterpriseConsole,
  createMultiTenantConsoleHandler,
  createPublishedAppHandler,
} from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'east'
const east = createEnterpriseConsole({
  tenant,
  store: postgresCheckpointStore({ tenant, pool: eastWorkflowPool }),
  studio: { agent: runEastAgent, knowledge: eastKnowledge }
})
const publishOrigin = 'https://apps.example.org'
const consoleHandler = createMultiTenantConsoleHandler({
  origin: 'https://console.example.org', publishOrigin,
  tenants: [{ name: '华东租户', console: east }],
  authenticate: resolveAdminSession
})
const publishedHandler = createPublishedAppHandler({
  origin: publishOrigin, tenants: [east],
  authenticate: resolveEmployeeSession,
  allow: canRunApp,
  embedOrigins: ['https://portal.example.org']
})
```

- 将两个处理器分别挂到对应来源，保留原始 Host，来源只写协议、主机和可选端口。扩充租户时向两端登记同一个新实例。每家企业使用自己的存储角色、知识权限和经审核的插件。
- `authenticate(token, signal)` 从企业登录系统校验有效期、身份及离职状态，返回 `{ tenant, user }` 或 `null`。`allow(principal, app, signal)` 按企业、员工和应用复验操作权限，必须明确返回 `true`。URL 中的 `tenant` 仅预填表单，`X-Console-Tenant` 必须与可信会话一致。
- 已生成的项目可以直接使用 [studio-host.mjs](../examples/templates/studio-host.mjs) 的 `createStudioHost`。在原配置中传入 `publishOrigin`、`authenticateApp` 和可选的 `embedOrigins`，返回的 `handler` 处理管理请求，`publishedHandler` 处理员工请求。省略 `publishOrigin` 时只提供管理处理器及服务端 `invoke`。
- 默认禁止嵌入。将门户的完整来源加入 `embedOrigins`，再使用发布中心生成的 iframe。页面中的员工独立验证身份，令牌不要放进 URL。父页面没有跨域读取应用数据的权限。

```html
<iframe src="https://apps.example.org/apps/triage?tenant=east"
  title="工单分流" width="100%" height="820"
  loading="lazy" referrerpolicy="no-referrer"></iframe>
```

## 管理企业配额与暂停

开户任务只执行一次 `east.bootstrap`，提供至少一名有效管理员。存量数据默认使用 1,000 个有效席位、500 个应用、总预算不限、业务运行中。再次开户返回冲突，不能覆盖旧数据。持久化部署参见[控制台指南](console.md)。

```js
await east.bootstrap({
  members: [
    { id: 'ops', name: '企业管理员', role: 'admin', department: 'IT', active: true },
    { id: 'lin', name: '员工', role: 'member', department: '客服', active: true }
  ],
  apps: [],
  policy: { maxSeats: 50, maxApps: 12, maxBudget: 5000 * 1_000_000, paused: false }
})
```

管理员调用 `apply(who, cmd)` 或向管理服务 `POST /api/action` 提交下列命令。每次使用刚刚读取的 `(await instance.view(who)).version`。若其他人或应用刚写入，刷新并核对后再提交。网页从「企业与租户」查看资源占用和最近治理记录。

| 命令 | 影响 |
| --- | --- |
| `{ type: 'quota', version, maxSeats, maxApps, maxBudget }` | 有效席位 1–1,000，应用 0–500。停用应用仍占名额和预算。预算单位为百万分之一元，`null` 不限，0 表示不分配。不能将上限降至占用量以下 |
| `{ type: 'pause', version }` | 拦截已发布调用、试运行、发布、新增插件授权、审批提交和通过、预算预占。仍可管理配置、撤权、拒绝、保存草稿和结算已有账单 |
| `{ type: 'resume', version }` | 恢复可用的发布版本。已下线的流程需要重新发布 |

![企业资源配额和运行状态](assets/studio-tenant.png)

[企业开户与登录指南](onboarding.zh-CN.md)介绍如何持久化配置并绑定组织成员。[模型与成本](model-center.zh-CN.md)可按应用核对用量。

配额由本企业管理员维护。宿主应另行约束合同额度和平台停服策略。付费操作需要宿主接入 `reserve`、`settle` 和账单核对。暂停会在后续授权检查时中止旧运行，已完成的外部调用不会回滚。
