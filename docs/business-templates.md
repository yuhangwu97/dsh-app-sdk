# 从模板创建企业智能体

使用包含本功能的源码构建 SDK。示例需要 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），目标路径须为新目录。安装依赖需要访问 npm，运行演示无需模型密钥。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init inventory ./stock-agent
cd stock-agent
npm install --ignore-scripts
npm start
npm start -- --reject
npm start -- --lost-reply
```

库存模板查询 WH01 的 USB-C 转接头并申请预留两件。默认模拟另一位仓管审批，可用量从 12 变为 10。拒绝后仍为 12。响应丢失时使用原单查回执，可用量为 10。每次启动使用全新模拟数据。

## 选择模板

替换上面的 `inventory`，即可为其他部门创建智能体。各单部门模板默认只开放下面两项操作。

| 模板 | 查询 | 需审批的操作 |
| --- | --- | --- |
| `hr` | `getLeaveBalance` 假期余额 | `requestLeave` 请假 |
| `finance` | `getBudget` 成本中心预算 | `submitExpense` 报销 |
| `inventory` | `getStock` 仓库可用量 | `reserveStock` 预留 |
| `procurement` | `getPurchaseOrder` 采购单 | `requestPurchase` 按报价申请采购 |
| `sales` | `getSalesOrder` 销售单 | `requestReturn` 退货申请 |
| `service` | `getTicket` 工单 | `assignTicket` 指派人员 |

需要跨部门协作时，可生成 `replenishment` 体验库存补货，或用 [office](business.md) 体验出差前的三部门联合查询。已有 `pilot-*` 模板继续提供只读建议。

## 配置真实服务

1. 编辑 `agent.config.json` 的应用名、操作清单和[路径与字段映射](connector-mapping.md)。保留随附的 SDK 归档。执行 `npx --no-install dsh-app business inventory --json` 查看库存操作及字段。
2. 参照项目 README 提供 `host.mjs`。宿主的 `app` 提供租户、认证、模型和持久存储，`gateway` 提供服务地址、短期令牌回调与权限策略。已有本地回调可改用 `connector`。
3. 执行 `npm start -- --serve`，默认监听 `127.0.0.1:4321`。此模式不加载 `domain-demo.mjs`、`fixture.json` 和自动审批。接入实际模型可能产生费用。由独立获权用户处理审批，下游须在事务内复验权限与版本，按幂等键保存回执。

## 组合多个领域

已有服务端项目可在一个 `createApp` 内组合领域。下例的 `hrService`、`erp` 由宿主提供，类型为 `BusinessOperations`，可以直接使用 `defineConnector` 的返回值。

```ts
import { createApp, hr, finance, inventory } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'office', name: 'travel', tenant, authenticate, model, storage,
  features: [
    hr({ connector: hrService, operations: ['getLeaveBalance'] }),
    finance({ connector: erp, operations: ['getBudget'] }),
    inventory({ connector: erp, operations: ['getStock', 'reserveStock'] }),
  ],
})
```

省略 `operations` 时只启用该领域已绑定的操作。跨领域选择、缺少对应绑定、空列表或重复操作名都会被拒绝。可与已有 `business` 配置组合，操作名不得重叠。写入操作仍须审批。完整契约见[办公智能体](business.md)。

## 前端审批与申请记录

在启用审批中心的服务端挂载 `app.handler`。以下片段使用同一份源码的客户端。审批人查看待处理、已处理和处理历史，申请人通过“我的申请”查看本人进度与回执。实际能看到的记录由服务端按当前身份决定。

```tsx
import * as React from 'react'
import { createClient, createReactChat } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const { DshApprovalInbox, DshTaskCenter } = createReactChat(React)

function Office({ account }: { account: string }) {
  return <>
    <DshApprovalInbox client={client} userKey={account} />
    <DshTaskCenter client={client} userKey={account} />
  </>
}
```

Vue 3 使用 `createVueChat(Vue)` 返回的同名组件，传入 `:client="client"` 和 `:user-key="account"`。宿主提供 `getSessionToken`。同一客户端切换租户或账户时同步更换 `userKey`，清除上一位用户的记录和未完成读取，勿把令牌作为 `userKey`。组件可接收 `title` 与样式 `nonce`。审批结果未确认时先刷新查原单，组件不会自动重交审批。查看一般后台任务请继续使用 [useDshTask](task-client.md)。
