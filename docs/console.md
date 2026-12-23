# Enterprise console · 企业管理控制台

[自由画布](studio.zh-CN.md) · [应用发布和企业配额](publishing.zh-CN.md) · [Enterprise app studio](studio.md) · [Publishing and tenant policy](publishing.md)

用管理控制台核对成员角色、应用预算、审批和操作记录。先用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）在本机试用，示例只监听回环地址，退出后清空数据。请勿通过代理公开演示环境。实际部署需使用独立来源、服务端会话和租户专属存储。

[生产验收](production.md) · [授权策略](organization.md) · [PostgreSQL 测试](../test/integration/console-postgres.test.mjs) · [HTTP 测试](../test/console-http.test.mjs)

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and [`@yuhangwu97/dsh-app-sdk@0.12.0`](distribution.md). From `0.12.0` the console lives in the separate [`@yuhangwu97/dsh-app-studio`](studio-package.md) package, and `dsh-app console` requires it installed (`npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`); the CLI prints a `NOT_CONFIGURED` install hint when it is missing. The demo binds to loopback and stores synthetic data in memory. It includes administrator, reviewer and read-only auditor sessions. Never publish the demo through a proxy. For an actual deployment, use a dedicated origin, a server-side session resolver and a tenant-bound store. The static documentation site has no connection to your console.

## 本地体验

先按[安装指南](distribution.md#中文说明)从 npm 安装核心 SDK，并从 GitHub Release 安装 [`@yuhangwu97/dsh-app-studio`](studio-package.md)（`npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`），在业务项目目录执行以下命令。浏览器打开终端输出的地址。端口被占用时省略 `--port 18773` 即可自动分配。

```sh
npx --no-install dsh-app console --demo --port 18773
```

也可以在 `main`（或 `v0.12.0` 标签）源码根目录直接构建并启动。两种方式任选其一。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js console --demo --port 18773
```

![本机合成数据演示，工作总览展示成员、应用预算、待审批和六项目标环境检查](assets/console-demo.png)

1. 用管理员演示账号设置成员角色，修改应用预算或启停应用。总览显示实付、预占和待审批数量。
2. 退出后选择审批员，打开审批收件箱，处理一张单据。处理结果和处理人显示在原记录，审计列表记录本次变更。
3. 切换为审计员核对结果。审计员可查看成员、应用、审批、操作记录和报告，不能修改数据。普通成员无后台访问权。
4. 管理员可在生产验收页导入 [JSON 报告](verification.md)。只保存最近一份，来源和签名需独立核实。演示数据随进程退出清空，按 Ctrl+C 停止。请勿输入真实令牌、个人信息或客户数据。

## 接到自己的服务

每个租户使用独立的持久化存储与服务端配置。先按项目的 PostgreSQL 部署流程创建租户绑定的 workflow 角色和表。以下为服务端接线示例，`pool`、`resolveSession` 和 `allowOperation` 由宿主提供。初始化仅在开户任务执行一次。重复初始化会返回 `REVISION_CONFLICT`，不会覆盖旧状态。

```js
import { createEnterpriseConsole, createConsoleHandler } from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'shop'
const admin = createEnterpriseConsole({
  tenant,
  store: postgresCheckpointStore({ tenant, pool }),
})

async function provision() {
  await admin.bootstrap({
    members: [
      { id: 'ops', name: '运营', department: 'IT', active: true, role: 'admin' },
      { id: 'employee', name: '申请人', department: '服务部', active: true, role: 'member' },
    ],
    apps: [{ id: 'support', name: '客服助手', enabled: true, budget: 500_000_000 }],
  })
}

const listener = createConsoleHandler({
  console: admin,
  origin: 'https://admin.example.org',
  authenticate: (token, signal) => resolveSession(token, signal),
})
const authorizeOperation = admin.grant('support', allowOperation)
```

- 将 `listener` 挂到专用 HTTPS 服务根路径。代理保留原始 Host，限制连接数、请求时长和频率。网页通过 Bearer 会话访问，令牌只保存在页面内存，退出清除本地状态。宿主负责签发、到期、撤销和单点登出。不要把供应商密钥交给浏览器。
- `resolveSession` 每次检查会话有效性，返回来自受信目录的 `{tenant, user}` 或 `null`，支持取消。角色来自当前租户的成员表。管理和审计角色能看到本租户全部审批摘要，摘要应只写必要信息。
- 把 `authorizeOperation` 传给网关的租户配置。原有策略须明确返回 true，应用也须已启用且成员在职、有权使用业务应用。未接入此回调的其他服务仍使用自己的授权机制。
- 写入携带当前版本号。收到 409 应重新读取再确认。管理员不能停用或降级自己。申请人不能自批。已停用应用、离职或已转审计岗的申请人只能由其他有权限的人员驳回相关待审单。

## 业务调用与账单

```js
const employee = { tenant, user: 'employee' } // 由业务会话解析
await admin.submit(employee, {
  id: 'claim-01', app: 'support', summary: '补偿退货运费', amount: 12_000_000,
})
// 在另一次请求中，读取处理结果并重新核验业务权限与原始单据
const task = await admin.decision(employee, 'support', 'claim-01')
if (task.status === 'approved') {
  await admin.reserve(employee, 'support', 'inference-01', 50_000)
  // 宿主执行一次获准的请求，拿到可信费用回执后再结算
  await admin.settle('inference-01', 43_000)
}
```

审批记录只表示决定，不会自动执行支付、写入业务系统或占用预算。业务服务需校验单据、金额和版本，并通过持久化幂等键约束副作用。示例中的申请金额和模型预算独立。后台以整数微元计账，页面显示人民币元。预占 ID 在租户内唯一，重复预占会冲突。同金额重复结算保持幂等，冲突金额需核查。真实费用可能高于预占，剩余不足时拒绝新预占。执行结果未知时保留预占并对账。只有确定没有费用时才结算为零。更复杂的部门、周期与模型路由见[预算模块](budget.md)，两套记录不会自动同步。

当前控制台使用每租户一个原子快照，最多 1,000 名成员、500 个应用、5,000 条申请和 10,000 条预占及结算记录。最近 1,000 条操作记录用于管理回看。需要长期合规留存时由宿主另行归档，不能依靠滚动列表。达到上限前规划迁移和归档，容量与并发须按实际部署验证。
