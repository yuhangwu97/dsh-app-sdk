# 应用发布与租户治理

把同一份已发布的流程交给员工使用、嵌入企业门户或通过 API 调用。三种入口共享应用授权、租户状态和发布版本。以下示例使用 dev.12 滚动包与 Node.js 24.9+。

## 从画布到员工页面

解压[企业工作空间](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，在含 `package.json` 的目录启动。已安装滚动包的项目可以直接用 `npx --no-install dsh-app console --studio --port 18874 --app-port 18875`。

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

| 入口 | 本机地址 | 谁来操作 |
| --- | --- | --- |
| [应用市场和画布](studio.zh-CN.md) | `http://127.0.0.1:18874/#market` | 管理员安装、试运行并发布 |
| 发布中心 | `http://127.0.0.1:18874/#releases` | 查看在线版本、复制接入代码或下线 |
| 工单分流应用 | `http://127.0.0.1:18875/apps/triage?tenant=demo` | 获准成员运行已发布版本 |
| 企业与租户 | `http://127.0.0.1:18874/#tenants` | 管理员调整配额、暂停和恢复业务 |

1. 以云帆科技管理员身份安装「工单分流」，ID 保留 `triage`。输入「申请退款」试运行，再输入「如何查物流」，对比两条路径。点击「发布」。
2. 进入「发布中心」，选择刚发布的应用。点击「打开应用」，在新页面使用演示成员，输入「申请退款」并运行。页面展示请求号、发布版本、执行步骤及待复核单号。回到控制台刷新，在审批收件箱查找该单号。
3. 切到「嵌入网页」，点击「预览嵌入效果」。本机演示仅允许当前控制台来源嵌入，在框内以成员身份单独登录。
4. 在画布上修改节点并保存草稿。成员仍调用旧的发布版本。重新发布后，新请求读取新版本。下线会移除发布版本、保留草稿，再次调用返回 403。应用页面的静态外壳仍可打开。
5. 想体验并行流程时，安装「项目周报」并试运行。对照进展和风险两个输出，确认最终汇总收到两份内容。

![应用发布中心](assets/studio-releases.png)

两端只监听回环地址。省略端口时读取终端打印的 `origin` 和 `publishOrigin`。本机演示使用内存数据，退出清空。演示 Agent 回显提示词，检索和内置插件在本机执行。已发布流程中的复核节点会创建演示审批单。请勿输入真实资料或把演示端口对外开放。

## 调用已发布应用

先完成上方发布步骤，再在第二个终端执行。下面的演示令牌只适用于本机云帆科技普通成员。每次调用分配新请求号。

```sh
curl -sS http://127.0.0.1:18875/api/apps/triage/run \
  -H 'Authorization: Bearer demo-member' \
  -H 'X-Console-Tenant: demo' \
  -H 'Content-Type: application/json' \
  --data "{\"input\":\"申请退款\",\"requestId\":\"$(node -p 'crypto.randomUUID()')\"}"
```

`POST /api/apps/{id}/run` 只接受 UTF-8 JSON。请求体最大 64 KiB。应用 ID 和请求号允许 1 至 64 个字母、数字、下划线或短横线。输入会去掉两端空白，不能为空，最长 2,000 个 UTF-16 单元。请求体只传 `input` 和 `requestId`，客户端不能覆盖版本、步骤或身份。

| 成功响应字段 | 如何使用 |
| --- | --- |
| `requestId` | 与原请求号一致。超时先排查原调用，不能依赖请求号自动去重所有外部操作 |
| `revision` | 实际执行的发布版本。管理配置的 `version` 还会随审批、成员或审计写入变化 |
| `output` | 最终文本。存在复核单时按待审草稿处理 |
| `trace` | 实际执行的节点，每项含 `id`、`kind` 和 `label`。中间原文只在管理员试运行时展示 |
| `approvalId` | 无复核时为 `null`，有复核时为待审批单号。宿主应安全保管正文，处理业务前复验决策和权限 |

错误体为 `{ "code": "DENIED" }` 等。401 检查会话，403 检查租户、成员、应用授权、发布和暂停状态，409 检查重复审批单号、版本或配额冲突，422 表示知识检索缺少依据，503 检查服务端适配器。输入格式错误返回 400，超大或非 JSON 请求返回 413 或 415。

![员工提交工单后查看实际执行路径和待复核单号](assets/studio-employee.png)

## createPublishedAppHandler

导出自 `@yuhangwu97/dsh-app-sdk`。它返回 Node.js 请求处理器。业务应用与管理控制台使用独立 HTTPS 来源和会话校验，同一租户共享一个 `EnterpriseConsole` 及其持久化存储。以下是宿主接线片段，连接池、会话、授权和模型回调由业务系统提供。

```js
import {
  createEnterpriseConsole, createMultiTenantConsoleHandler,
  createPublishedAppHandler, postgresCheckpointStore
} from '@yuhangwu97/dsh-app-sdk'

const tenant = 'east'
const east = createEnterpriseConsole({
  tenant,
  store: postgresCheckpointStore({ tenant, pool: eastWorkflowPool }),
  studio: { agent: runEastAgent, knowledge: eastKnowledge }
})
const publishOrigin = 'https://apps.example.org'
const consoleHandler = createMultiTenantConsoleHandler({
  origin: 'https://console.example.org', publishOrigin,
  tenants: [{ name: '华东公司', console: east }],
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

管理员调用 `apply(who, cmd)` 或向管理服务 `POST /api/action` 提交下列命令。每次使用刚刚读取的 `view(who).version`。若其他人或应用刚写入，刷新并核对后再提交。网页从「企业与租户」查看资源占用和最近治理记录。

| 命令 | 影响 |
| --- | --- |
| `{ type: 'quota', version, maxSeats, maxApps, maxBudget }` | 有效席位 1–1,000，应用 0–500。停用应用仍占名额和预算。预算单位为百万分之一元，`null` 不限，0 表示不分配。不能将上限降至占用量以下 |
| `{ type: 'pause', version }` | 拦截已发布调用、试运行、发布、新增插件授权、审批提交和通过、预算预占。仍可管理配置、撤权、拒绝、保存草稿和结算已有账单 |
| `{ type: 'resume', version }` | 恢复可用的发布版本。已下线的流程需要重新发布 |
| `{ type: 'unpublish', id, version }` | 只下线指定应用，保留编辑中的草稿 |

![企业资源配额和运行状态](assets/studio-tenant.png)

配额由本企业管理员维护。宿主应另行约束合同额度和平台停服策略。付费操作需要宿主接入 `reserve`、`settle` 和账单核对。暂停会在后续授权检查时中止旧运行，已完成的外部调用不会回滚。
